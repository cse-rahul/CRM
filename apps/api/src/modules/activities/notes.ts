import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AccessService, type ScopeSpec } from '../../core/access/access.service';
import { MODULES, type ModuleName } from '../../core/access/catalog';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { moduleDef } from '../../core/records/module-def';
import { RecordsService } from '../../core/records/records.service';
import { ZodPipe } from '../../core/validation/zod';

const NoteModule = z.string().transform((s) => s.toUpperCase()).pipe(z.enum(MODULES)).refine((m) => !!moduleDef(m), 'This module has no records');
const NoteText = z.object({
  title: z.string().trim().max(200).nullable().optional(),
  body: z.string().trim().min(1, 'Write something in the note').max(20_000),
});
const NewNote = NoteText.extend({ module: NoteModule, recordId: z.string().uuid() }).strict();
const EditNote = NoteText.partial().strict();
const ListNotes = z.object({ module: NoteModule, recordId: z.string().uuid() });

type NoteRow = Prisma.NoteGetPayload<{ include: { author: { select: { id: true; name: true } } } }>;

export interface NoteOut {
  id: string; module: string; recordId: string; title: string | null; body: string;
  author: { id: string; name: string }; createdAt: Date; updatedAt: Date; edited: boolean;
  can: { edit: boolean; delete: boolean };
}

/**
 * Notes on any record. Reading them needs the Notes right and sight of the record; adding one, the Notes create
 * right. Editing and deleting follow the Notes edit and delete rights with their scope over who wrote the note
 * (Own: your notes; Subordinates: also notes by people below you; All: anyone's). Each change is an event on the
 * record's timeline.
 */
@Injectable()
export class NotesService {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService, private readonly records: RecordsService) {}

  async list(module: ModuleName, recordId: string): Promise<{ items: NoteOut[]; canAdd: boolean }> {
    await this.access.assertCan('NOTE', 'view');
    await this.records.findVisible(this.records.def(module), recordId, 'view');
    const rows = await this.db.tx((tx) => tx.note.findMany({
      where: { module, recordId }, orderBy: { createdAt: 'desc' }, take: 500, include: { author: { select: { id: true, name: true } } },
    }));
    const [edit, del] = await Promise.all([this.rights('edit'), this.rights('delete')]);
    const roles = await this.authorRoles(rows.map((r) => r.createdBy));
    return {
      items: rows.map((r) => this.out(r, { edit: allows(edit, r.createdBy, roles.get(r.createdBy)), delete: allows(del, r.createdBy, roles.get(r.createdBy)) })),
      canAdd: await this.access.can('NOTE', 'create'),
    };
  }

  async create(input: z.infer<typeof NewNote>): Promise<NoteOut> {
    await this.access.assertCan('NOTE', 'create');
    const module = input.module as ModuleName;
    await this.records.findVisible(this.records.def(module), input.recordId, 'view');
    const p = RequestContext.principal();
    const note = await this.db.tx(async (tx) => {
      const row = await tx.note.create({
        data: { tenantId: p.tenantId, module, recordId: input.recordId, title: input.title || null, body: input.body, createdBy: p.userId },
        include: { author: { select: { id: true, name: true } } },
      });
      await this.event(tx, row, 'NOTE_ADDED');
      return row;
    });
    return this.out(note, { edit: await this.access.can('NOTE', 'edit'), delete: await this.access.can('NOTE', 'delete') });
  }

  async update(id: string, input: z.infer<typeof EditNote>): Promise<NoteOut> {
    const note = await this.writable(id, 'edit');
    const p = RequestContext.principal();
    const saved = await this.db.tx(async (tx) => {
      const row = await tx.note.update({
        where: { id },
        data: { ...(input.title !== undefined ? { title: input.title || null } : {}), ...(input.body !== undefined ? { body: input.body } : {}), updatedBy: p.userId },
        include: { author: { select: { id: true, name: true } } },
      });
      await this.event(tx, row, 'NOTE_UPDATED', note);
      return row;
    });
    return this.out(saved, { edit: true, delete: allows(await this.rights('delete'), saved.createdBy, (await this.authorRoles([saved.createdBy])).get(saved.createdBy)) });
  }

  async remove(id: string): Promise<void> {
    const note = await this.writable(id, 'delete');
    await this.db.tx(async (tx) => {
      await tx.note.delete({ where: { id } });
      await this.event(tx, note, 'NOTE_DELETED');
    });
  }

  /** The note, if the caller may change it: sight of its record, and the right over its author. Otherwise 404/403. */
  private async writable(id: string, action: 'edit' | 'delete'): Promise<NoteRow> {
    const note = await this.db.tx((tx) => tx.note.findUnique({ where: { id }, include: { author: { select: { id: true, name: true } } } }));
    if (!note || !moduleDef(note.module as ModuleName)) throw AppError.notFound();
    await this.access.assertCan('NOTE', 'view');
    await this.records.findVisible(this.records.def(note.module as ModuleName), note.recordId, 'view');
    const spec = await this.rights(action);
    if (!allows(spec, note.createdBy, (await this.authorRoles([note.createdBy])).get(note.createdBy))) {
      throw AppError.forbidden('NOTE_FORBIDDEN', note.createdBy === RequestContext.principal().userId
        ? `Your profile cannot ${action} notes`
        : `You can only ${action} notes you wrote`);
    }
    return note;
  }

  /** Whose notes the caller may edit or delete; nobody's without the right. */
  private async rights(action: 'edit' | 'delete'): Promise<ScopeSpec | null> {
    if (!(await this.access.can('NOTE', action))) return null;
    return this.access.scopeSpec('NOTE', 'edit', false);
  }

  private async authorRoles(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map();
    const users = await this.db.tx((tx) => tx.user.findMany({ where: { id: { in: unique } }, select: { id: true, role: { select: { path: true } } } }));
    return new Map(users.map((u) => [u.id, u.role?.path ?? '']));
  }

  private out(r: NoteRow, can: { edit: boolean; delete: boolean }): NoteOut {
    return {
      id: r.id, module: r.module, recordId: r.recordId, title: r.title, body: r.body, author: r.author,
      createdAt: r.createdAt, updatedAt: r.updatedAt, edited: r.updatedAt.getTime() - r.createdAt.getTime() > 1000, can,
    };
  }

  /** A note event on the record's timeline, with the start of the text so the timeline reads on its own. */
  private async event(tx: Tx, note: { id: string; tenantId: string; module: string; recordId: string; title: string | null; body: string }, action: string, before?: { title: string | null; body: string }): Promise<void> {
    const state = RequestContext.get();
    const p = state?.principal;
    const excerpt = (s: string) => (s.length > 200 ? `${s.slice(0, 200)}…` : s);
    await tx.auditEvent.create({
      data: {
        tenantId: note.tenantId, module: note.module, recordId: note.recordId, action, actorType: p?.actorType ?? 'USER', actorId: p?.userId ?? null,
        requestId: state?.requestId ?? null, ip: state?.ip ?? null,
        metadata: { noteId: note.id, title: note.title, excerpt: excerpt(note.body), ...(before ? { before: excerpt(before.body) } : {}) },
      },
    });
  }
}

/** Whether a scope covers a note's author: everyone, the caller, or someone in a role below (or a shared subtree). */
export function allows(spec: ScopeSpec | null, authorId: string, authorRole: string | undefined): boolean {
  if (!spec) return false;
  if (spec.all) return true;
  if (spec.ownerIds.includes(authorId)) return true;
  const role = authorRole ?? '';
  if (role && spec.ownerRolesBelow.some((path) => role.startsWith(`${path}/`))) return true;
  return !!role && spec.ownerRoleSubtrees.some((path) => role === path || role.startsWith(`${path}/`));
}

@Controller('notes')
export class NotesController {
  constructor(private readonly notes: NotesService) {}

  /** GET /notes?module=DEAL&recordId=… : newest first. */
  @Get()
  list(@Query(new ZodPipe(ListNotes)) q: z.infer<typeof ListNotes>) {
    return this.notes.list(q.module as ModuleName, q.recordId);
  }

  @Post()
  create(@Body(new ZodPipe(NewNote)) body: z.infer<typeof NewNote>) {
    return this.notes.create(body);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(EditNote)) body: z.infer<typeof EditNote>) {
    return this.notes.update(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.notes.remove(id);
  }
}

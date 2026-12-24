import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, FileDown } from 'lucide-react';
import { useState } from 'react';
import { useToast } from '@/components/Toast';
import { Button, Field, Menu, MenuItem, Select } from '@/components/ui';
import { api, downloadFile } from '@/lib/api';

export type PrintModule = 'QUOTE' | 'SALES_ORDER' | 'INVOICE';
export const PRINT_PATHS: Record<PrintModule, string> = { QUOTE: 'quotes', SALES_ORDER: 'sales-orders', INVOICE: 'invoices' };

export interface TemplateConfig {
  title: string; accentColor: string; font: 'Helvetica' | 'Times-Roman' | 'Courier'; fontSize: number;
  headerLines: string; headerText: string; introText: string; closingText: string; signatureText: string; footerText: string;
  sections: Record<string, boolean>; columns: { key: string; label: string }[];
}
export interface PrintTemplate { id: string; module: PrintModule; name: string; isDefault: boolean; config: TemplateConfig; updatedAt: string }
export interface TemplateList { standard: TemplateConfig; items: PrintTemplate[] }

export function usePrintTemplates(module: PrintModule | null, enabled = true) {
  return useQuery({
    queryKey: ['print-templates', module], enabled: !!module && enabled, staleTime: 60_000,
    queryFn: ({ signal }) => api<TemplateList>(`/print-templates?module=${module}`, { signal }),
  });
}

/** PDF download; with templates saved, a menu to pick which one (the default first). */
export function PdfButton({ module, id, number }: { module: PrintModule; id: string; number: string | null }) {
  const toast = useToast();
  const templates = usePrintTemplates(module);
  const [busy, setBusy] = useState(false);
  const items = templates.data?.items ?? [];
  const download = async (templateId?: string) => {
    setBusy(true);
    const noun = module === 'SALES_ORDER' ? 'sales-order' : module === 'INVOICE' ? 'invoice' : 'quote';
    try {
      await downloadFile(`/${PRINT_PATHS[module]}/${id}/pdf${templateId ? `?templateId=${templateId}` : ''}`, `${(number ?? noun).replace(/[^\w.-]+/g, '-')}.pdf`);
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not download the PDF', 'error'); }
    finally { setBusy(false); }
  };
  if (!items.length) return <Button variant="outline" loading={busy} onClick={() => void download()}><FileDown className="size-4" /> PDF</Button>;
  const hasDefault = items.some((t) => t.isDefault);
  return (
    <Menu button={(toggle) => <Button variant="outline" loading={busy} onClick={toggle} aria-haspopup="menu"><FileDown className="size-4" /> PDF <ChevronDown className="size-3.5" /></Button>}>
      {(close) => (
        <>
          {!hasDefault && <MenuItem icon={<Check />} onClick={() => { close(); void download(); }}>Standard</MenuItem>}
          {items.map((t) => (
            <MenuItem key={t.id} icon={t.isDefault ? <Check /> : <FileDown />} hint={t.isDefault ? 'Default' : undefined} onClick={() => { close(); void download(t.id); }}>{t.name}</MenuItem>
          ))}
        </>
      )}
    </Menu>
  );
}

/** Which template the emailed PDF prints with; nothing shows while the organisation has none. */
export function TemplateSelect({ module, value, onChange }: { module: PrintModule; value: string; onChange: (id: string) => void }) {
  const templates = usePrintTemplates(module);
  const items = templates.data?.items ?? [];
  if (!items.length) return null;
  const fallback = items.find((t) => t.isDefault)?.name ?? 'Standard';
  return (
    <Field label="PDF template">
      {(p) => (
        <Select {...p} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{`Default (${fallback})`}</option>
          {items.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
      )}
    </Field>
  );
}

import { randomUUID } from 'node:crypto';
import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { normaliseIp } from '../net/ip';
import { RequestContext } from './request-context';

const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

/** Opens the request context (request id, IP, user agent) that the rest of the request runs inside. */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const incoming = req.header('x-request-id');
    const requestId = incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader('x-request-id', requestId);
    RequestContext.run(
      { requestId, ip: normaliseIp(req.ip), userAgent: req.header('user-agent') ?? undefined },
      () => next(),
    );
  }
}

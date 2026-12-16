import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { ZodError } from 'zod';
import { RequestContext } from '../context/request-context';
import { AppError } from './app-error';

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const body = this.toBody(exception);
    body.requestId = RequestContext.get()?.requestId;
    if (body.statusCode >= 500) this.logger.error(exception instanceof Error ? exception.stack : exception);
    res.status(body.statusCode).json(body);
  }

  private toBody(e: unknown): ErrorBody {
    if (e instanceof AppError) {
      return { statusCode: e.statusCode, code: e.code, message: e.message, details: e.details };
    }
    if (e instanceof ZodError) {
      return {
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        message: 'The request is not valid',
        details: e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      };
    }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2002') return { statusCode: 409, code: 'DUPLICATE', message: 'A record with these values already exists', details: e.meta };
      if (e.code === 'P2025') return { statusCode: 404, code: 'NOT_FOUND', message: 'Not found' };
      if (e.code === 'P2003') return { statusCode: 422, code: 'INVALID_REFERENCE', message: 'A referenced record does not exist' };
    }
    if (e instanceof HttpException) {
      const status = e.getStatus();
      return { statusCode: status, code: status === 404 ? 'NOT_FOUND' : 'HTTP_ERROR', message: e.message };
    }
    return { statusCode: 500, code: 'INTERNAL', message: 'Something went wrong' };
  }
}

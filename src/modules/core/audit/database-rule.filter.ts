import { type ArgumentsHost, Catch, Injectable } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { QueryFailedError } from 'typeorm';

/** Database rules raised with SQLSTATE AG400 (such as "no invoices for a prospect") are answered as 400 with their message. */
@Catch(QueryFailedError)
@Injectable()
export class DatabaseRuleFilter extends BaseExceptionFilter {
  override catch(exception: QueryFailedError, host: ArgumentsHost): void {
    const driver = exception.driverError as { code?: string; message?: string };
    if (driver?.code !== 'AG400') return super.catch(exception, host);
    host.switchToHttp().getResponse<{ status(code: number): { json(body: unknown): void } }>().status(400).json({ statusCode: 400, message: driver.message ?? exception.message, error: 'Bad Request' });
  }
}

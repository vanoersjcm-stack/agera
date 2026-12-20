import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import type { Observable } from 'rxjs';
import { type OptionalModule, OperationsService } from './operations.service.js';

const MODULE_OF: Record<string, OptionalModule> = {
  vehicles: 'fleet',
  apparel: 'apparel',
  rma: 'rma',
  'stock-claims': 'rma',
  rackjobbing: 'rackjobbing',
  planograms: 'planograms',
};

/** Changes in a module that Workspace setup turned off are refused; existing records stay readable. */
@Injectable()
export class ModuleSwitchInterceptor implements NestInterceptor {
  constructor(private readonly ops: OperationsService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const request = context.switchToHttp().getRequest<{ method: string; originalUrl?: string; url: string }>();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      const segment = /\/(?:operations|field)\/([a-z-]+)/.exec(request.originalUrl ?? request.url)?.[1];
      const module = segment ? MODULE_OF[segment] : undefined;
      if (module) await this.ops.assertModule(module);
    }
    return next.handle();
  }
}

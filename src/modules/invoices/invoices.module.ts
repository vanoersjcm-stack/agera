import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CoreModule } from '../core/core.module.js';
import { UserModule } from '../user/user.module.js';
import { Invoice } from './invoice.entity.js';
import { InvoicesController } from './invoices.controller.js';
import { InvoicesService } from './invoices.service.js';
import { PurchaseInvoicesController } from './purchase-invoices.controller.js';
import { PurchaseInvoicesService } from './purchase-invoices.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([Invoice]), CoreModule, UserModule],
  controllers: [InvoicesController, PurchaseInvoicesController],
  providers: [InvoicesService, PurchaseInvoicesService],
  exports: [InvoicesService],
})
export class InvoicesModule {}

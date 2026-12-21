import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module.js';
import { UserModule } from '../user/user.module.js';
import { MailHistoryService } from './mail-history.service.js';
import { MailSyncService } from './mail-sync.service.js';
import { MailController, MailSettingsController } from './mail.controller.js';
import { MailService } from './mail.service.js';
import { MailboxService } from './mailbox.service.js';
import { OutboxService } from './outbox.service.js';

@Module({
  imports: [CoreModule, UserModule],
  controllers: [MailController, MailSettingsController],
  providers: [MailService, MailboxService, OutboxService, MailHistoryService, MailSyncService],
  exports: [MailService, OutboxService],
})
export class MailModule {}

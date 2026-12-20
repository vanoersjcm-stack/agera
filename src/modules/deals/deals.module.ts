import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CoreModule } from '../core/core.module.js';
import { UserModule } from '../user/user.module.js';
import { CommercialModule } from '../commercial/commercial.module.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { MailModule } from '../mail/mail.module.js';
import { DealsController, MilestonesController } from './deals.controller.js';
import { DealsService, MilestonesService } from './deals.service.js';
import { DealStageChange } from './entities/deal-stage-change.entity.js';
import { Deal } from './entities/deal.entity.js';
import { RoomMilestone } from './entities/room-milestone.entity.js';

@Module({
  imports: [TypeOrmModule.forFeature([Deal, DealStageChange, RoomMilestone]), CoreModule, UserModule, CommercialModule, DocumentsModule, MailModule],
  controllers: [DealsController, MilestonesController],
  providers: [DealsService, MilestonesService],
})
export class DealsModule {}

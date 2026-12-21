import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import configuration from './config/configuration.js';
import { CoreModule } from './modules/core/core.module.js';
import { MailModule } from './modules/mail/mail.module.js';

/** Mail worker (own container, MAIL_SYNC=on): IMAP sync of every connected mailbox and outbox retries; serves no HTTP. */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, load: [configuration] }), EventEmitterModule.forRoot(), CoreModule, MailModule],
})
class MailWorkerModule {}

async function bootstrap(): Promise<void> {
  process.env.MAIL_SYNC = 'on';
  const app = await NestFactory.createApplicationContext(MailWorkerModule);
  app.enableShutdownHooks();
  // The sync timers are unref'd so the API can shut down cleanly; this keeps the worker process alive.
  setInterval(() => undefined, 60_000);
}

void bootstrap();

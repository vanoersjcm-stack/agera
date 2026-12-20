import { Controller, Get, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOkResponse, ApiOperation, ApiProperty, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { Public } from '../auth/public.decorator.js';
import type { KeycloakConfig } from '../../config/configuration.js';
import { StorageService } from './storage/storage.service.js';

type CheckStatus = 'ok' | 'down';

export class HealthCheckDto {
  @ApiProperty({ enum: ['ok', 'down'] })
  status!: CheckStatus;

  @ApiProperty({ example: 4, description: 'Response time in milliseconds' })
  ms!: number;

  @ApiProperty({ required: false, description: 'Why the dependency is down' })
  error?: string;
}

export class HealthDto {
  @ApiProperty({ enum: ['ok', 'degraded', 'down'], description: 'down: the database is unreachable (HTTP 503); degraded: storage or login is unreachable' })
  status!: 'ok' | 'degraded' | 'down';

  @ApiProperty({ example: { database: { status: 'ok', ms: 2 }, storage: { status: 'ok', ms: 1 }, auth: { status: 'ok', ms: 12 } } })
  checks!: Record<'database' | 'storage' | 'auth', HealthCheckDto>;
}

const TIMEOUT_MS = 3000;

async function probe(work: () => Promise<unknown>): Promise<HealthCheckDto> {
  const start = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([work(), new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer within ${TIMEOUT_MS} ms`)), TIMEOUT_MS)))]);
    return { status: 'ok', ms: Date.now() - start };
  } catch (error) {
    return { status: 'down', ms: Date.now() - start, error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    private readonly config: ConfigService,
  ) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Health of Agera and its dependencies: database, file storage and login service (no authentication)' })
  @ApiOkResponse({ type: HealthDto })
  @ApiServiceUnavailableResponse({ type: HealthDto, description: 'The database is unreachable' })
  async check(@Res({ passthrough: true }) res: { status(code: number): unknown }): Promise<HealthDto> {
    const realm = this.config.getOrThrow<KeycloakConfig>('keycloak').realmUrl;
    const [database, storage, auth] = await Promise.all([
      probe(() => this.dataSource.query('SELECT 1')),
      probe(() => this.storage.check()),
      probe(async () => {
        const r = await fetch(`${realm}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (!r.ok) throw new Error(`login service answered ${r.status}`);
      }),
    ]);
    const status = database.status === 'down' ? 'down' : storage.status === 'down' || auth.status === 'down' ? 'degraded' : 'ok';
    if (status === 'down') res.status(503);
    return { status, checks: { database, storage, auth } };
  }
}

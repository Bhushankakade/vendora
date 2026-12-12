import { Controller, Get, Header } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import * as client from 'prom-client';
import { Public } from '../../common/decorators/public.decorator';

const register = new client.Registry();
client.collectDefaultMetrics({ register });

@ApiTags('Health & Observability')
@Controller('metrics')
export class MetricsController {
  @Get()
  @Public()
  @Header('Content-Type', register.contentType)
  @ApiOperation({ summary: 'Prometheus metrics endpoint' })
  async getMetrics(): Promise<string> {
    return register.metrics();
  }
}

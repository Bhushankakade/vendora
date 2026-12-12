import { Global, Module } from '@nestjs/common';
import { SellersModule } from '../sellers/sellers.module';
import { JobsService } from './jobs.service';

@Global()
@Module({
  imports: [SellersModule],
  providers: [JobsService],
  exports: [JobsService],
})
export class JobsModule {}

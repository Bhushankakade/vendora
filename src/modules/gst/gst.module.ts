import { Global, Module } from '@nestjs/common';
import { GstController } from './gst.controller';
import { GstService } from './gst.service';

@Global()
@Module({
  controllers: [GstController],
  providers: [GstService],
  exports: [GstService],
})
export class GstModule {}

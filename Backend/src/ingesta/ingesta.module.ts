import { Module } from '@nestjs/common';
import { IngestaController } from './ingesta.controller';
import { IngestaService } from './ingesta.service';
import { AlcanceProgramaModule } from '../common/alcance/alcance-programa.module';
import { ProgramasModule } from '../programas/programas.module';

@Module({
  imports: [AlcanceProgramaModule, ProgramasModule],
  controllers: [IngestaController],
  providers: [IngestaService],
})
export class IngestaModule {}

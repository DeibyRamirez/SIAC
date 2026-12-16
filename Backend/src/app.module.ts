import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';
import { configuracionEnv } from './common/config/configuracion.env';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { UsuariosModule } from './usuarios/usuarios.module';
import { DocumentosModule } from './documentos/documentos.module';
import { PlantillasModule } from './plantillas/plantillas.module';
import { ProgramasModule } from './programas/programas.module';
import { BusquedaModule } from './busqueda/busqueda.module';
import { AprobacionModule } from './aprobacion/aprobacion.module';
import { VigenciasModule } from './vigencias/vigencias.module';
import { NotificacionesModule } from './notificaciones/notificaciones.module';
import { PowerBiModule } from './powerbi/powerbi.module';
import { AlmacenamientoModule } from './almacenamiento/almacenamiento.module';
import { EstructuraModule } from './estructura/estructura.module';
import { IntegracionModule } from './integracion/integracion.module';
import { IngestaModule } from './ingesta/ingesta.module';
import { AcreditacionModule } from './acreditacion/acreditacion.module';
import { MetricasModule } from './metricas/metricas.module';
import { ConfiguracionModule } from './configuracion/configuracion.module';
import { SaludModule } from './salud/salud.module';
import { CifrasInstitucionalesModule } from './cifras-institucionales/cifras-institucionales.module';
import { MiddlewareContextoRls } from './prisma/middleware-contexto-rls';
import { limiteLoginIntentosIp, limiteLoginTtlMs } from './common/config/limites-auth';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [configuracionEnv] }),
    ThrottlerModule.forRoot({
      throttlers: [
        { name: 'login', ttl: limiteLoginTtlMs(), limit: limiteLoginIntentosIp() },
        { name: 'cifras', ttl: 60_000, limit: 120 },
      ],
    }),
    ScheduleModule.forRoot(),
    PrismaModule,
    ConfiguracionModule,
    AlmacenamientoModule,
    AuthModule,
    UsuariosModule,
    DocumentosModule,
    PlantillasModule,
    ProgramasModule,
    BusquedaModule,
    AprobacionModule,
    VigenciasModule,
    NotificacionesModule,
    PowerBiModule,
    EstructuraModule,
    IntegracionModule,
    IngestaModule,
    AcreditacionModule,
    MetricasModule,
    SaludModule,
    CifrasInstitucionalesModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(MiddlewareContextoRls).forRoutes('*');
  }
}

import { Injectable } from '@nestjs/common';

import { ConfigService } from '@nestjs/config';

import {

  S3Client,

  PutObjectCommand,

  GetObjectCommand,

  DeleteObjectCommand,

  HeadBucketCommand,

} from '@aws-sdk/client-s3';

import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import {

  createReadStream,

  existsSync,

  mkdirSync,

  writeFileSync,

  readFileSync,

  unlinkSync,

} from 'fs';

import { resolve, dirname, sep } from 'path';

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'crypto';

import { sanitizarSegmentoClaveS3 } from './utilidades-nombre-archivo';



export type TipoBucket = 'evidencias' | 'plantillas' | 'documentos';

function segmentoTramite(tipoTramite?: string | null): string {
  if (!tipoTramite?.trim()) return 'General';
  const limpio = tipoTramite.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  return limpio || 'General';
}

function anioActual(): number {
  return new Date().getFullYear();
}

@Injectable()

export class AlmacenamientoService {

  private readonly s3Client: S3Client | null;

  private readonly bucketEvidencias: string;

  private readonly bucketPlantillas: string;

  private readonly bucketDocumentos: string;

  private readonly usarLocal: boolean;

  private readonly rutaLocal: string;

  /** Secreto para firmar URLs locales; en producción se deriva de JWT_SECRETO (obligatorio). */
  private readonly secretoFirmaUrl: string;

  constructor(private readonly config: ConfigService) {

    this.usarLocal = config.get('S3_USAR_ALMACEN_LOCAL') === 'true';

    this.rutaLocal = config.get('ALMACEN_LOCAL_RUTA') ?? './almacen-local';

    const secretoConfigurado =
      config.get<string>('JWT_SECRETO')?.trim() ||
      config.get<string>('ALMACEN_LOCAL_FIRMA_SECRETO')?.trim();
    // Si falta (p. ej. pruebas unitarias aisladas), cada proceso genera uno efímero.
    this.secretoFirmaUrl = secretoConfigurado || randomBytes(32).toString('hex');

    this.bucketEvidencias = config.get('S3_BUCKET') ?? 'evidencias';

    this.bucketPlantillas = config.get('S3_BUCKET_PLANTILLAS') ?? 'plantillas';

    this.bucketDocumentos = config.get('S3_BUCKET_DOCUMENTOS') ?? 'documentos';



    if (!this.usarLocal) {

      this.s3Client = new S3Client({

        endpoint: config.get('S3_ENDPOINT'),

        region: config.get('S3_REGION') ?? 'ca-central-1',

        credentials: {

          accessKeyId: config.get('S3_ACCESS_KEY') ?? '',

          secretAccessKey: config.get('S3_SECRET_KEY') ?? '',

        },

        forcePathStyle: true,

      });

    } else {

      this.s3Client = null;

      if (!existsSync(this.rutaLocal)) {

        mkdirSync(this.rutaLocal, { recursive: true });

      }

    }

  }



  generarClaveEvidencia(
    evidenciaId: string,
    nombreOriginal: string,
    version = 1,
    opciones?: { tipoTramite?: string | null; programaId?: string | null },
  ): string {
    const anio = anioActual();
    const tramite = segmentoTramite(opciones?.tipoTramite);
    const programa = opciones?.programaId?.trim() || 'institucion';
    const nombre = sanitizarSegmentoClaveS3(nombreOriginal);
    return `evidencias/${anio}/${tramite}/${programa}/${evidenciaId}/v${version}/${nombre}`;
  }

  generarClavePlantilla(
    plantillaId: string,
    nombreOriginal: string,
    opciones?: { tipoTramite?: string | null },
  ): string {
    const anio = anioActual();
    const tramite = segmentoTramite(opciones?.tipoTramite);
    const nombre = sanitizarSegmentoClaveS3(nombreOriginal);
    return `plantillas/${anio}/${tramite}/${plantillaId}/${nombre}`;
  }



  /**
   * Clave ASCII para Supabase Storage (R-D 3a): tildes, «ñ», rayas y espacios del nombre o
   * de la carpeta hacían fallar la subida con «Invalid key».
   */
  generarClaveDocumento(
    carpeta: string,
    nombreOriginal: string,
    opciones?: { tipoTramite?: string | null },
  ): string {
    const anio = anioActual();
    const tramite = segmentoTramite(opciones?.tipoTramite);
    const carpetaNormalizada =
      carpeta
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '') || 'general';
    return `documentos/${anio}/${tramite}/${carpetaNormalizada}/${randomUUID()}/${sanitizarSegmentoClaveS3(nombreOriginal)}`;
  }

  resolverTipoBucketDesdeClave(clave: string): TipoBucket {
    const limpia = clave.replace(/^\/+/, '');
    if (limpia.startsWith('plantillas/')) return 'plantillas';
    if (limpia.startsWith('documentos/')) return 'documentos';
    return 'evidencias';
  }

  /**
   * Comprueba que los buckets configurados existan (R-D 3b). En modo local siempre existen.
   * No lanza: devuelve el resultado por bucket para registrarlo o mostrarlo en el diagnóstico.
   */
  async verificarBuckets(): Promise<{ tipo: TipoBucket; bucket: string; existe: boolean; error?: string }[]> {
    const tipos: TipoBucket[] = ['evidencias', 'plantillas', 'documentos'];
    return Promise.all(
      tipos.map(async (tipo) => {
        const bucket = this.resolverBucket(tipo);
        if (this.usarLocal) return { tipo, bucket, existe: true };
        try {
          await this.s3Client!.send(new HeadBucketCommand({ Bucket: bucket }));
          return { tipo, bucket, existe: true };
        } catch (error) {
          const nombre = (error as { name?: string }).name ?? 'Error';
          return { tipo, bucket, existe: false, error: `${nombre}: ${(error as Error).message}` };
        }
      }),
    );
  }



  private resolverBucket(tipo: TipoBucket): string {

    if (tipo === 'plantillas') return this.bucketPlantillas;

    if (tipo === 'documentos') return this.bucketDocumentos;

    return this.bucketEvidencias;

  }

  private resolverRutaLocal(clave: string): string {
    const raiz = resolve(this.rutaLocal);
    const ruta = resolve(raiz, clave);
    if (ruta !== raiz && !ruta.startsWith(`${raiz}${sep}`)) {
      throw new Error('La clave de archivo sale del almacén local.');
    }
    return ruta;
  }

  private firmarClaveLocal(clave: string, expiraEn: number): string {
    return createHmac('sha256', this.secretoFirmaUrl)
      .update(`${clave}\n${expiraEn}`)
      .digest('hex');
  }

  verificarFirmaUrlLocal(clave: string, expira: string, firma: string): boolean {
    if (!/^\d+$/.test(expira) || !/^[0-9a-f]{64}$/i.test(firma)) return false;
    const expiraEn = Number.parseInt(expira, 10);
    if (!Number.isSafeInteger(expiraEn) || expiraEn < Math.floor(Date.now() / 1000)) return false;
    const esperada = this.firmarClaveLocal(clave, expiraEn);
    const recibida = Buffer.from(firma.toLowerCase(), 'utf8');
    const calculada = Buffer.from(esperada, 'utf8');
    if (recibida.length !== calculada.length) return false;
    return timingSafeEqual(recibida, calculada);
  }



  async subirArchivo(

    buffer: Buffer,

    clave: string,

    tipo: TipoBucket = 'evidencias',

    mimeType?: string,

  ): Promise<{ clave: string; bucket: string }> {

    const bucket = this.resolverBucket(tipo);



    if (this.usarLocal) {

      const rutaCompleta = this.resolverRutaLocal(clave);

      const dir = dirname(rutaCompleta);

      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

      writeFileSync(rutaCompleta, buffer);

      return { clave, bucket: 'local' };

    }



    await this.s3Client!.send(

      new PutObjectCommand({

        Bucket: bucket,

        Key: clave,

        Body: buffer,

        ContentType: mimeType,

      }),

    );



    return { clave, bucket };

  }



  async obtenerBuffer(clave: string, tipo: TipoBucket = 'evidencias'): Promise<Buffer> {

    if (this.usarLocal) {

      return readFileSync(this.resolverRutaLocal(clave));

    }



    const bucket = this.resolverBucket(tipo);

    const respuesta = await this.s3Client!.send(

      new GetObjectCommand({ Bucket: bucket, Key: this.normalizarClave(clave) }),

    );

    const bytes = await respuesta.Body!.transformToByteArray();

    return Buffer.from(bytes);

  }



  /** Corrige claves legacy con prefijo duplicado (evidencias/evidencias/...). */
  private normalizarClave(clave: string): string {
    const limpia = clave.replace(/^\/+/, '');
    if (limpia.startsWith('evidencias/evidencias/')) {
      return limpia.replace(/^evidencias\//, '');
    }
    return limpia;
  }



  async generarUrlFirmada(

    clave: string,

    tipo: TipoBucket = 'evidencias',

    expiraSegundos = 3600,

  ): Promise<{ url: string; expiraEn: number }> {

    if (this.usarLocal) {

      const expiraEpoch = Math.floor(Date.now() / 1000) + expiraSegundos;
      const firma = this.firmarClaveLocal(clave, expiraEpoch);
      return {
        url: `/api/v1/almacen-local/${clave}?expira=${expiraEpoch}&firma=${firma}`,
        expiraEn: expiraSegundos,
      };

    }



    const bucket = this.resolverBucket(tipo);

    const claveNormalizada = this.normalizarClave(clave);

    const comando = new GetObjectCommand({ Bucket: bucket, Key: claveNormalizada });

    const url = await getSignedUrl(this.s3Client!, comando, { expiresIn: expiraSegundos });

    return { url, expiraEn: expiraSegundos };

  }



  existeArchivoLocal(clave: string): boolean {
    if (!this.usarLocal) return false;
    try {
      return existsSync(this.resolverRutaLocal(clave));
    } catch {
      return false;
    }
  }

  crearStreamDescarga(clave: string) {

    if (this.usarLocal) {

      return createReadStream(this.resolverRutaLocal(clave));

    }

    throw new Error('Stream S3 no implementado — usar generarUrlFirmada u obtenerBuffer');

  }



  obtenerEstadoConexion() {

    return {

      modo: this.usarLocal ? 'local' : 'supabase_s3',

      bucketEvidencias: this.bucketEvidencias,

      bucketPlantillas: this.bucketPlantillas,

      bucketDocumentos: this.bucketDocumentos,

      endpoint: this.usarLocal ? this.rutaLocal : (this.s3Client ? 'configurado' : 'no_configurado'),

    };

  }



  async eliminarArchivo(clave: string, tipo: TipoBucket = 'evidencias'): Promise<void> {

    if (this.usarLocal) {

      const ruta = this.resolverRutaLocal(clave);

      if (existsSync(ruta)) unlinkSync(ruta);

      return;

    }



    const bucket = this.resolverBucket(tipo);

    await this.s3Client!.send(

      new DeleteObjectCommand({ Bucket: bucket, Key: this.normalizarClave(clave) }),

    );

  }

}



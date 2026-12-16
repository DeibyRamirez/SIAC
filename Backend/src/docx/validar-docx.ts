import { BadRequestException } from '@nestjs/common';
import JSZip from 'jszip';

const ATRIBUTO_W_CHAR = /(\bw:char\s*=\s*)(["'])([^"']*)\2/g;
const REGEX_CARACTER_HEXADECIMAL = /^[0-9A-Fa-f]{1,6}$/;
const ETIQUETA_RELACIONAMIENTO = /<Relationship\b[^>]*\/?>/gi;
const ATRIBUTO_TARGET_MODE = /\bTargetMode\s*=\s*(["'])([^"']*)\1/i;
const ATRIBUTO_TARGET = /(\bTarget\s*=\s*)(["'])([^"']*)\2/i;
const ESQUEMAS_URL_PERMITIDOS = new Set(['http', 'https', 'mailto', 'tel']);

function decodificarEntidadesXml(valor: string): string {
  return valor
    .replace(/&#x([0-9a-f]+);/gi, (_coincidencia, hex: string) => {
      try {
        return String.fromCodePoint(Number.parseInt(hex, 16));
      } catch {
        return '';
      }
    })
    .replace(/&#(\d+);/g, (_coincidencia, decimal: string) => {
      try {
        return String.fromCodePoint(Number.parseInt(decimal, 10));
      } catch {
        return '';
      }
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function esquemaUrlPeligroso(valor: string): boolean {
  const normalizado = decodificarEntidadesXml(valor)
    .replace(/[\u0000-\u0020]+/g, '')
    .toLowerCase();
  if (!normalizado || normalizado.startsWith('#') || normalizado.startsWith('/')) {
    return false;
  }
  const coincidencia = normalizado.match(/^([a-z][a-z0-9+.-]*):/);
  if (!coincidencia) return false;
  return !ESQUEMAS_URL_PERMITIDOS.has(coincidencia[1]);
}

/**
 * Rechaza documentos con contenido que docx-preview interpreta como HTML/URL ejecutable:
 * - `w:sym/@w:char` debe ser un código hexadecimal;
 * - relaciones externas solo pueden usar http, https, mailto o tel.
 */
export async function validarDocxSeguro(buffer: Buffer): Promise<void> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new BadRequestException('El archivo no es un documento Word (.docx) válido.');
  }

  for (const archivo of Object.values(zip.files)) {
    if (archivo.dir) continue;
    if (/\.xml$/i.test(archivo.name)) {
      const xml = await archivo.async('string');
      for (const coincidencia of xml.matchAll(ATRIBUTO_W_CHAR)) {
        const valor = coincidencia[3] ?? '';
        if (!REGEX_CARACTER_HEXADECIMAL.test(valor)) {
          throw new BadRequestException(
            'El documento contiene símbolos con un formato no permitido.',
          );
        }
      }
      continue;
    }
    if (/\.rels$/i.test(archivo.name)) {
      const xml = await archivo.async('string');
      for (const etiqueta of xml.matchAll(ETIQUETA_RELACIONAMIENTO)) {
        const texto = etiqueta[0];
        const modo = texto.match(ATRIBUTO_TARGET_MODE)?.[2]?.trim().toLowerCase();
        if (modo !== 'external') continue;
        const target = texto.match(ATRIBUTO_TARGET)?.[3] ?? '';
        if (esquemaUrlPeligroso(target)) {
          throw new BadRequestException(
            'El documento contiene enlaces externos con un esquema no permitido.',
          );
        }
      }
    }
  }
}

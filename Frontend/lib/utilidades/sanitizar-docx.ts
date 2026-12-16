import JSZip from 'jszip'

const REGEX_CARACTER_HEXADECIMAL = /^[0-9A-Fa-f]{1,6}$/
const ATRIBUTO_W_CHAR = /(\bw:char\s*=\s*)(["'])([^"']*)\2/g
const ETIQUETA_RELACIONAMIENTO = /<Relationship\b[^>]*\/?>/gi
const ATRIBUTO_TARGET_MODE = /\bTargetMode\s*=\s*(["'])([^"']*)\1/i
const ATRIBUTO_TARGET = /(\bTarget\s*=\s*)(["'])([^"']*)\2/i
const ESQUEMAS_URL_PERMITIDOS = new Set(['http:', 'https:', 'mailto:', 'tel:'])

function decodificarEntidadesXml(valor: string): string {
  return valor
    .replace(/&#x([0-9a-f]+);/gi, (_coincidencia, hex: string) => {
      try {
        return String.fromCodePoint(Number.parseInt(hex, 16))
      } catch {
        return ''
      }
    })
    .replace(/&#(\d+);/g, (_coincidencia, decimal: string) => {
      try {
        return String.fromCodePoint(Number.parseInt(decimal, 10))
      } catch {
        return ''
      }
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function esquemaUrlPeligroso(valor: string): boolean {
  const normalizado = decodificarEntidadesXml(valor)
    .replace(/[\u0000-\u0020]+/g, '')
    .toLowerCase()
  if (!normalizado || normalizado.startsWith('#') || normalizado.startsWith('/')) {
    return false
  }
  const coincidencia = normalizado.match(/^([a-z][a-z0-9+.-]*):/)
  if (!coincidencia) return false
  return !ESQUEMAS_URL_PERMITIDOS.has(`${coincidencia[1]}:`)
}

function neutralizarRelacionExterna(etiqueta: string): string {
  const modo = etiqueta.match(ATRIBUTO_TARGET_MODE)?.[2]?.trim().toLowerCase()
  if (modo !== 'external') return etiqueta
  const target = etiqueta.match(ATRIBUTO_TARGET)
  if (!target || !esquemaUrlPeligroso(target[3])) return etiqueta
  return etiqueta.replace(ATRIBUTO_TARGET, (_coincidencia, prefijo: string, comilla: string) => {
    return `${prefijo}${comilla}#${comilla}`
  })
}

/**
 * Limpia un DOCX antes de pasarlo a docx-preview:
 * - reemplaza valores `w:char` que no sean hexadecimales (evita la inyección de HTML en renderSymbol);
 * - neutraliza relaciones externas con esquemas peligrosos como `javascript:` (renderHyperlink).
 */
export async function sanitizarDocxParaPreview(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(buffer)
  } catch {
    // Un archivo que no es ZIP fallará igualmente en docx-preview; no hay riesgo de renderizarse.
    return buffer
  }
  let modificado = false

  for (const archivo of Object.values(zip.files)) {
    if (archivo.dir) continue
    if (/\.xml$/i.test(archivo.name)) {
      const xml = await archivo.async('string')
      let saneado = xml.replace(ATRIBUTO_W_CHAR, (coincidencia, prefijo: string, comilla: string, valor: string) => {
        if (REGEX_CARACTER_HEXADECIMAL.test(valor)) return coincidencia
        modificado = true
        return `${prefijo}${comilla}FFFD${comilla}`
      })
      if (saneado !== xml) zip.file(archivo.name, saneado)
      continue
    }
    if (/\.rels$/i.test(archivo.name)) {
      const xml = await archivo.async('string')
      const saneado = xml.replace(ETIQUETA_RELACIONAMIENTO, (etiqueta) => {
        const limpia = neutralizarRelacionExterna(etiqueta)
        if (limpia !== etiqueta) modificado = true
        return limpia
      })
      if (saneado !== xml) zip.file(archivo.name, saneado)
    }
  }

  if (!modificado) return buffer
  return zip.generateAsync({ type: 'arraybuffer' })
}

function urlPermitidaEnAtributo(valor: string, esSrc: boolean): boolean {
  const normalizado = valor
    .trim()
    .toLowerCase()
    .replace(/[\u0000-\u0020]+/g, '')
  if (!normalizado || normalizado.startsWith('#') || normalizado.startsWith('/')) return true
  const coincidencia = normalizado.match(/^([a-z][a-z0-9+.-]*):/)
  if (!coincidencia) return true
  const esquema = coincidencia[1]
  if (['http', 'https', 'mailto', 'tel'].includes(esquema)) return true
  if (esSrc && esquema === 'blob') return true
  if (esSrc && esquema === 'data' && /^data:image\/(png|jpe?g|gif|webp);/i.test(normalizado)) {
    return true
  }
  return false
}

const ETIQUETAS_PELIGROSAS = 'script, iframe, object, embed, link, meta, base'

/**
 * Segunda capa de defensa tras renderAsync: elimina nodos ejecutables, manejadores inline
 * y URLs con esquemas peligrosas antes de exponer el DOM renderizado.
 */
export function neutralizarDomDocx(contenedor: HTMLElement): void {
  for (const elemento of Array.from(contenedor.querySelectorAll(ETIQUETAS_PELIGROSAS))) {
    elemento.remove()
  }
  for (const elemento of Array.from(contenedor.querySelectorAll('*'))) {
    for (const atributo of Array.from(elemento.attributes)) {
      const nombre = atributo.name.toLowerCase()
      if (nombre.startsWith('on') || nombre === 'srcdoc' || nombre === 'formaction') {
        elemento.removeAttribute(atributo.name)
        continue
      }
      if ((nombre === 'href' || nombre === 'xlink:href') && !urlPermitidaEnAtributo(atributo.value, false)) {
        elemento.removeAttribute(atributo.name)
        continue
      }
      if (nombre === 'src' && !urlPermitidaEnAtributo(atributo.value, true)) {
        elemento.removeAttribute(atributo.name)
      }
    }
  }
}

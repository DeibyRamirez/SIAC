import JSZip from 'jszip';
import { BadRequestException } from '@nestjs/common';
import { validarDocxSeguro } from './validar-docx';

async function docxCon(partes: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [ruta, contenido] of Object.entries(partes)) zip.file(ruta, contenido);
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
}

describe('validarDocxSeguro', () => {
  it('acepta documentos con w:char hexadecimal y enlaces http/https', async () => {
    const docx = await docxCon({
      'word/document.xml': '<w:document><w:body><w:sym w:char="F0E0"/></w:body></w:document>',
      'word/_rels/document.xml.rels':
        '<Relationships><Relationship Id="rId1" Target="https://siac.uniautonoma.edu.co" TargetMode="External"/></Relationships>',
    });
    await expect(validarDocxSeguro(docx)).resolves.toBeUndefined();
  });

  it('rechaza un w:char con HTML inyectado', async () => {
    const docx = await docxCon({
      'word/document.xml':
        '<w:document><w:body><w:sym w:char="41;&gt;&lt;img src=x onerror=alert(1)&gt;"/></w:body></w:document>',
    });
    await expect(validarDocxSeguro(docx)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rechaza relaciones externas con esquema javascript: u otros esquemas no permitidos', async () => {
    const docx = await docxCon({
      'word/document.xml': '<w:document/>',
      'word/_rels/document.xml.rels':
        '<Relationships><Relationship Id="rId1" Target="java&#115;cript:alert(1)" TargetMode="External"/></Relationships>',
    });
    await expect(validarDocxSeguro(docx)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rechaza archivos que no son ZIP', async () => {
    await expect(validarDocxSeguro(Buffer.from('no-es-zip'))).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

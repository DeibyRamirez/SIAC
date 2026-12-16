// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { neutralizarDomDocx, sanitizarDocxParaPreview } from './sanitizar-docx';

async function docxMalicioso(): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r>
    <w:sym w:font="Wingdings" w:char="41;><img src=x onerror=alert(1)>"/>
    <w:sym w:font="Wingdings" w:char="F0E0"/>
  </w:r></w:p></w:body>
</w:document>`,
  );
  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://siac.uniautonoma.edu.co" TargetMode="External"/>
</Relationships>`,
  );
  return zip.generateAsync({ type: 'arraybuffer' });
}

describe('sanitizarDocxParaPreview', () => {
  it('neutraliza w:char malicioso y relaciones javascript: conservando las válidas', async () => {
    const original = await docxMalicioso();
    const saneado = await sanitizarDocxParaPreview(original);
    expect(saneado).not.toBe(original);

    const zip = await JSZip.loadAsync(saneado);
    const documento = await zip.file('word/document.xml')!.async('string');
    expect(documento).not.toContain('<img');
    expect(documento).toContain('w:char="FFFD"');
    expect(documento).toContain('w:char="F0E0"');

    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
    expect(rels).not.toContain('javascript:');
    expect(rels).toContain('Target="#"');
    expect(rels).toContain('https://siac.uniautonoma.edu.co');
  });

  it('no reescribe el ZIP si el documento no tiene contenido peligroso', async () => {
    const zip = new JSZip();
    zip.file('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>Hola</w:t></w:r></w:p></w:body></w:document>');
    const original = await zip.generateAsync({ type: 'arraybuffer' });
    const saneado = await sanitizarDocxParaPreview(original);
    expect(saneado).toBe(original);
  });
});

describe('neutralizarDomDocx', () => {
  it('elimina manejadores inline, etiquetas ejecutables y href/javascript:', () => {
    const contenedor = document.createElement('div');
    contenedor.innerHTML =
      '<p><img src="x" onerror="alert(1)"><a href="javascript:alert(2)">malo</a><a href="https://siac.uniautonoma.edu.co">bueno</a></p><script>alert(3)</script><span onmouseover="x()">texto</span>';
    neutralizarDomDocx(contenedor);

    expect(contenedor.querySelector('script')).toBeNull();
    expect(contenedor.querySelector('img')?.hasAttribute('onerror')).toBe(false);
    expect(contenedor.querySelector('span')?.hasAttribute('onmouseover')).toBe(false);
    const enlaces = Array.from(contenedor.querySelectorAll('a'));
    expect(enlaces[0].hasAttribute('href')).toBe(false);
    expect(enlaces[1].getAttribute('href')).toBe('https://siac.uniautonoma.edu.co');
  });
});

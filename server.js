const express = require('express');
const multer = require('multer');
const xml2js = require('xml2js');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const archiver = require('archiver');

const app = express();
const port = 3000;

const upload = multer({ dest: 'uploads/' });
app.use(express.static('public'));
app.use('/downloads', express.static(path.join(__dirname, 'public', 'downloads')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.post('/generar', upload.single('xml'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Sube un XML' });

  const xmlPath = req.file.path;
  const xmlData = fs.readFileSync(xmlPath, 'utf-8');

  try {
    const parser = new xml2js.Parser({ explicitArray: false });
    const result = await parser.parseStringPromise(xmlData);
    const c = result['cfdi:Comprobante'];
    const tfd = c['cfdi:Complemento']['tfd:TimbreFiscalDigital'];

    const datos = {
      folio: c.$.Folio,
      fecha: formatDate(c.$.Fecha),
      fechaLarga: formatDateLarga(c.$.Fecha),
      uuid: tfd.$.UUID.toUpperCase(),
      emisor: c['cfdi:Emisor'].$.Nombre,
      rfcEmisor: c['cfdi:Emisor'].$.Rfc,
      receptor: c['cfdi:Receptor'].$.Nombre,
      subtotal: parseFloat(c.$.SubTotal).toFixed(2),
      iva: parseFloat(c['cfdi:Impuestos'].$.TotalImpuestosTrasladados || 0).toFixed(2),
      total: parseFloat(c.$.Total).toFixed(2),
      totalLetras: numeroALetras(parseFloat(c.$.Total)),
      conceptos: c['cfdi:Conceptos']['cfdi:Concepto'].map(con => ({
        cantidad: parseFloat(con.$.Cantidad).toFixed(2),
        unidad: con.$.Unidad,
        descripcion: con.$.Descripcion.toUpperCase(),
        precio: parseFloat(con.$.ValorUnitario).toFixed(2),
        importe: parseFloat(con.$.Importe).toFixed(2)
      }))
    };

    const browser = await puppeteer.launch({ headless: true });
    const pdfs = [];

    const docs = [
      { name: 'SOL', template: 'sol.html' },
      { name: 'OC', template: 'oc.html' },
      { name: 'CR', template: 'cr.html' },
      { name: 'OP', template: 'op.html' }
    ];

    for (const doc of docs) {
      const html = fs.readFileSync(path.join(__dirname, 'templates', doc.template), 'utf-8');
      const rendered = render(html, datos);
      const pdfPath = path.join(__dirname, 'public', 'downloads', `${doc.name}_${datos.folio}.pdf`);
      await pageToPdf(browser, rendered, pdfPath);
      pdfs.push(pdfPath);
    }

    await browser.close();

    const zipPath = path.join(__dirname, 'public', 'downloads', `HALACHO_${datos.folio}.zip`);
    await zipFiles(pdfs, zipPath);

    fs.unlinkSync(xmlPath);

    res.json({ zip: `/downloads/HALACHO_${datos.folio}.zip` });

  } catch (err) {
    console.error(err);
    if (fs.existsSync(xmlPath)) fs.unlinkSync(xmlPath);
    res.status(500).json({ error: err.message });
  }
});

// === FUNCIONES ===
function formatDate(d) {
  const date = new Date(d);
  return `${date.getDate().toString().padStart(2, '0')}/${(date.getMonth()+1).toString().padStart(2, '0')}/${date.getFullYear()}`;
}

function formatDateLarga(d) {
  const dias = ['domingo','lunes','martes','miércoles','jueves','viernes','sábado'];
  const meses = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
  const date = new Date(d);
  return `${dias[date.getDay()]}, ${date.getDate()} de ${meses[date.getMonth()]} de ${date.getFullYear()}`;
}

function render(html, data) {
  return html.replace(/{{(.*?)}}/g, (_, key) => {
    const keys = key.trim().split('.');
    let val = data;
    for (const k of keys) val = val?.[k];
    return val || '';
  });
}

async function pageToPdf(browser, html, path) {
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: 'networkidle0' });
  await page.pdf({ path, format: 'Letter', printBackground: true, margin: { top: 20, bottom: 20, left: 15, right: 15 } });
  await page.close();
}

function zipFiles(files, output) {
  return new Promise((resolve, reject) => {
    const stream = fs.createWriteStream(output);
    const archive = archiver('zip');
    stream.on('close', resolve);
    archive.on('error', reject);
    archive.pipe(stream);
    files.forEach(f => archive.file(f, { name: path.basename(f) }));
    archive.finalize();
  });
}

function numeroALetras(num) {
  const u = ['','UN ','DOS ','TRES ','CUATRO ','CINCO ','SEIS ','SIETE ','OCHO ','NUEVE '];
  const d = ['','DIEZ ','VEINTE ','TREINTA ','CUARENTA ','CINCUENTA ','SESENTA ','SETENTA ','OCHENTA ','NOVENTA '];
  const c = ['','CIENTO ','DOSCIENTOS ','TRESCIENTOS ','CUATROCIENTOS ','QUINIENTOS ','SEISCIENTOS ','SETECIENTOS ','OCHOCIENTOS ','NOVECIENTOS '];
  const e = ['DIEZ ','ONCE ','DOCE ','TRECE ','CATORCE ','QUINCE ','DIECISEIS ','DIECISIETE ','DIECIOCHO ','DIECINUEVE '];

  function m1000(n) {
    let cen = Math.floor(n / 100), dec = Math.floor((n % 100) / 10), uni = n % 10, r = '';
    if (cen > 0) r += c[cen];
    if (dec === 1 && uni > 0) r += e[uni];
    else if (dec > 1) { r += d[dec]; if (uni > 0) r += 'Y ' + u[uni]; }
    else if (uni > 0) r += u[uni];
    return r;
  }

  let ent = Math.floor(num), dec = Math.round((num - ent) * 100), letras = '';
  if (ent >= 1000) {
    let mil = Math.floor(ent / 1000);
    letras += (mil === 1 ? 'MIL ' : m1000(mil) + 'MIL ');
    ent %= 1000;
  }
  if (ent > 0) letras += m1000(ent);
  return `SON: ${letras.trim()} PESOS ${dec}/100 M.N.`;
}

app.listen(port, () => console.log(`http://localhost:${port}`));
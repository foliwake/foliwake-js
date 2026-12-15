// A site's script that reads the page's indexed file and leaves what it found on <html>, for
// tools/indexed-file-engine-check.mjs. It is bundled with the reader into the site's code.
import { dataLinks, openIndexedFile } from '@foliwake/client/indexed-file';

async function read() {
  const link = dataLinks(document).find(({ name }) => name === 'games.fwix');
  const file = await openIndexedFile(link.url, { accept: ['test/1'] });
  const last = file.meta.records - 1;
  const [value, missing] = [await file.get([last]), await file.get([last + 1])];
  const page = await file.scan({ from: [last - 4] });
  const earlier = await file.get([last - 200]);
  return {
    link,
    records: last + 1,
    bytes: value.length,
    missing,
    rows: page.rows.length,
    earlier: earlier.length,
    stats: file.stats,
  };
}

const report = (result) => (document.documentElement.dataset.indexedFile = JSON.stringify(result));
read().then(report, (error) => report({ error: String(error), code: error.code }));

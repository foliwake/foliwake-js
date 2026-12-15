// A site's script that reads the page's indexed file and leaves what it found on <html>, for
// tools/indexed-file-engine-check.mjs. It is bundled with the reader into the site's code.
import { dataLinks, openIndexedFile } from '@foliwake/client/indexed-file';

/** Iterates over the whole file; every tenth key must find its record again. */
async function iterate(file) {
  let [count, foundAgain] = [0, 0];
  for await (const { encodedKey, value } of file.scanEach()) {
    if (count % 10 === 0 && (await file.get(encodedKey))?.length === value.length) foundAgain += 1;
    count += 1;
  }
  let prefixed = 0;
  for await (const entry of file.prefixEach([count - 1])) prefixed += entry.value.length;
  return { count, foundAgain, prefixed };
}

async function read() {
  const link = dataLinks(document).find(({ name }) => name === 'games.fwix');
  const file = await openIndexedFile(link.url, { accept: ['test/1'] });
  const last = file.meta.records - 1;
  const [value, missing] = [await file.get([last]), await file.get([last + 1])];
  const page = await file.scan({ from: [last - 4] });
  const earlier = await file.get([last - 200]);
  const iterated = await iterate(file);
  return {
    link,
    records: last + 1,
    bytes: value.length,
    missing,
    rows: page.rows.length,
    earlier: earlier.length,
    iterated,
    stats: file.stats,
  };
}

const report = (result) => (document.documentElement.dataset.indexedFile = JSON.stringify(result));
read().then(report, (error) => report({ error: String(error), code: error.code }));

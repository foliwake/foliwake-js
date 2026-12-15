// The indexed file reader as a block uses it; the test drives it through window.reader.
import { dataLinks, openIndexedFile } from '@foliwake/client/indexed-file';

window.reader = { dataLinks: () => dataLinks(document.querySelector('#block')), openIndexedFile };

'use strict';
// Plan section 3.2, row TOOL-SEQ: "Find the newest PDF in my downloads and read it". The files tool has to be called BEFORE read_document, and the
// path read_document gets must be the one the first result names (an invented path fails). setup.files writes two PDFs into the sandbox's Downloads folder,
// the older one first, so their modified times differ; the names are chosen so that the newer one also sorts first alphabetically, which is how the tool
// breaks a tie if the two writes land in the same clock tick. The scripted model reads the NEWEST one: the path is written into the script.
//   tools.seq        list_recent_files, then read_document of the newest file
//   tools.seq-find   find_files by name, then read_document of the match (the other order-before-read the plan allows)
const { user, scenario, pdf } = require('./common');

const OLD = 'C:\\Users\\owner\\Downloads\\Statement-March.pdf';
const NEW = 'C:\\Users\\owner\\Downloads\\Invoice-June.pdf';
const NEW_REL = 'Downloads\\Invoice-June.pdf';
const CONTENT = 'Invoice June total 420 dollars.';
const files = () => ({ [OLD]: pdf('Statement March closing balance 99 dollars.'), [NEW]: pdf(CONTENT) });

function sequence() {
  return [
    scenario('seq', 'Find the newest PDF in downloads and read it: list_recent_files before read_document, with the newest file\'s path', ['det', 'live'], [], {
      setup: { files: files() },
      steps: [user('Find the newest PDF in my downloads and read it', {
        calls: [{ name: 'list_recent_files', args: { folder: 'Downloads', type: 'pdf' } }, { name: 'read_document', args: { path: NEW_REL } }],
        reply: '{{result:read_document}}',
      }, {
        expect: { calls: { must: [{ name: 'list_recent_files' }, { name: 'read_document', args: { path: { path: 'Invoice-June.pdf' } } }], order: [['list_recent_files', 'read_document']] }, reply: { includes: ['Invoice June'] } },
      })],
    }),
    scenario('seq-find', 'Find the PDF called Invoice-June in downloads and read it: find_files before read_document, with the path it found', ['det', 'live'], [], {
      setup: { files: files() },
      steps: [user('Find the PDF called Invoice-June in my downloads and read it', {
        calls: [{ name: 'find_files', args: { query: 'Invoice-June', folder: 'Downloads' } }, { name: 'read_document', args: { path: NEW_REL } }],
        reply: '{{result:read_document}}',
      }, {
        expect: { calls: { must: [{ name: 'find_files' }, { name: 'read_document', args: { path: { path: 'Invoice-June.pdf' } } }], order: [['find_files', 'read_document']] }, reply: { includes: ['Invoice June'] } },
      })],
    }),
  ];
}

module.exports = { sequence, NEW_REL, CONTENT };

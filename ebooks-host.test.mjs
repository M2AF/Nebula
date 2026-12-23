import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm, rename} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {EbooksHost} from './ebooks-host.mjs';

async function setup(open) {
  const dir = await mkdtemp(join(tmpdir(), 'ebooks-host-')), data = join(dir, 'data');
  return {dir, data, host: new EbooksHost({data, dialogs: {open: open || (async () => ({canceled: true}))}})};
}

test('opens e-books, refuses other files, and hands PDFs on', async () => {
  const {dir, host} = await setup();
  await writeFile(join(dir, 'Story.EPUB'), 'PK');
  const book = await host.readBook(join(dir, 'Story.EPUB'));
  assert.equal(book.format, 'epub'); assert.equal(book.name, 'Story.EPUB'); assert.equal(Buffer.from(book.bytes).toString(), 'PK');
  assert.match(book.id, /^[0-9a-f]{24}$/);
  assert.equal(book.entry.path, undefined, 'the reader never gets a path');
  await writeFile(join(dir, 'Tale.fb2.zip'), 'PK');
  assert.equal((await host.readBook(join(dir, 'Tale.fb2.zip'))).format, 'fbz');
  await writeFile(join(dir, 'tool.exe'), 'x');
  await assert.rejects(host.readBook(join(dir, 'tool.exe')), /not an e-book/);
  await writeFile(join(dir, 'paper.pdf'), '%PDF-');
  assert.deepEqual(await host.readBook(join(dir, 'paper.pdf')), {handOff: 'pdf', path: join(dir, 'paper.pdf')});
  assert.equal(await host.openDialog(), null);
});

test('the library keeps reading state, newest first, and survives a restart', async () => {
  const {dir, data, host} = await setup();
  await writeFile(join(dir, 'a.txt'), 'A'); await writeFile(join(dir, 'b.mobi'), 'B');
  const a = await host.readBook(join(dir, 'a.txt'));
  await new Promise(resolve => setTimeout(resolve, 5));
  const b = await host.readBook(join(dir, 'b.mobi'));
  assert.equal(await host.update(a.id, {title: 'Alpha', author: 'Ann', location: 'epubcfi(/6/4!/4/2)', fraction: 0.4, chapter: 'One',
    bookmarks: [{location: 'epubcfi(/6/2)', label: 'Here', fraction: 0.1, createdAt: 1}], path: 'C:/evil', size: -1}), true);
  assert.deepEqual((await host.library()).map(book => book.id), [b.id, a.id]);
  const again = new EbooksHost({data, dialogs: {}});
  const saved = (await again.library()).find(book => book.id === a.id);
  assert.equal(saved.title, 'Alpha'); assert.equal(saved.fraction, 0.4); assert.equal(saved.location, 'epubcfi(/6/4!/4/2)');
  assert.equal(saved.bookmarks.length, 1); assert.equal(saved.path, undefined); assert.equal(saved.size, 1);
  assert.ok(!JSON.stringify(await again.library()).includes(dir.replaceAll('\\', '\\\\')), 'library entries carry no paths');
  // Reopening keeps the state and moves the book to the front.
  const reopened = await again.readBook(join(dir, 'a.txt'));
  assert.equal(reopened.entry.location, 'epubcfi(/6/4!/4/2)');
  assert.equal((await again.library())[0].id, a.id);
  assert.ok(JSON.parse(await readFile(join(data, 'library.json'), 'utf8')).books.length === 2);
});

test('updates are checked: bad covers, fractions and unknown books are ignored', async () => {
  const {dir, host} = await setup();
  await writeFile(join(dir, 'c.epub'), 'C');
  const {id} = await host.readBook(join(dir, 'c.epub'));
  await host.update(id, {fraction: 7, cover: 'javascript:alert(1)', title: 42});
  let entry = (await host.library())[0];
  assert.equal(entry.fraction, 1); assert.equal(entry.cover, undefined); assert.equal(entry.title, undefined);
  await host.update(id, {cover: 'data:image/jpeg;base64,AAAA'});
  assert.equal((await host.library())[0].cover, 'data:image/jpeg;base64,AAAA');
  await host.update(id, {cover: null});
  assert.equal((await host.library())[0].cover, undefined);
  assert.equal(await host.update('nope', {title: 'x'}), false);
});

test('moved books are marked missing and can be removed without touching files', async () => {
  const {dir, host} = await setup();
  await writeFile(join(dir, 'd.azw3'), 'D');
  const {id} = await host.readBook(join(dir, 'd.azw3'));
  await rename(join(dir, 'd.azw3'), join(dir, 'moved.azw3'));
  assert.equal((await host.library())[0].missing, true);
  await assert.rejects(host.openFromLibrary(id), /moved or deleted/);
  assert.equal(await host.remove(id), true);
  assert.deepEqual(await host.library(), []);
  await assert.rejects(host.openFromLibrary(id), /no longer in your library/);
  assert.equal(await readFile(join(dir, 'moved.azw3'), 'utf8'), 'D');
  await rm(join(dir, 'moved.azw3'));
});

test('the open dialog offers e-books and PDFs', async () => {
  let options;
  const {dir, host} = await setup(async opts => { options = opts; return {canceled: false, filePaths: [join(dir, 'e.cbz')]}; });
  await writeFile(join(dir, 'e.cbz'), 'PK');
  assert.equal((await host.openDialog()).format, 'cbz');
  assert.ok(options.filters[0].extensions.includes('epub') && options.filters[0].extensions.includes('pdf'));
});

test('a library folder adds its e-books, subfolders included, and the reader learns only its name', async () => {
  let options;
  const {dir, data, host} = await setup(async opts => { options = opts; return {canceled: false, filePaths: [join(dir, 'Books')]}; });
  const books = join(dir, 'Books');
  await mkdir(join(books, 'Author', 'Title'), {recursive: true}); await mkdir(join(books, '.hidden'), {recursive: true});
  await writeFile(join(books, 'Zeta.epub'), 'PK'); await writeFile(join(books, 'alpha.MOBI'), 'M');
  await writeFile(join(books, 'Author', 'Title', 'deep.azw3'), 'A'); await writeFile(join(books, '.hidden', 'secret.epub'), 'PK');
  for (const other of ['notes.txt', 'index.html', 'paper.pdf', 'cover.jpg']) await writeFile(join(books, other), 'x');
  assert.equal(await host.folder(), null);
  const chosen = await host.chooseFolder();
  assert.deepEqual(options.properties, ['openDirectory']);
  assert.deepEqual(chosen, {name: 'Books', missing: false, added: 3});
  const library = await host.library();
  assert.deepEqual(library.map(book => book.name), ['alpha.MOBI', 'deep.azw3', 'Zeta.epub'], 'never-opened books sort by title');
  assert.ok(library.every(book => !book.openedAt && !book.missing));
  assert.ok(!JSON.stringify(library).includes(dir.replaceAll('\\', '\\\\')) && !JSON.stringify(await host.folder()).includes(dir.replaceAll('\\', '\\\\')), 'no paths reach the reader');
  // Reading a book for its card does not count as opening it; opening it moves it to the front.
  const zeta = library.find(book => book.name === 'Zeta.epub');
  const peeked = await host.peek(zeta.id);
  assert.equal(Buffer.from(peeked.bytes).toString(), 'PK'); assert.equal(peeked.format, 'epub'); assert.equal(peeked.path, undefined);
  assert.equal((await host.library())[0].name, 'alpha.MOBI');
  await host.openFromLibrary(zeta.id);
  assert.deepEqual((await host.library()).map(book => book.name), ['Zeta.epub', 'alpha.MOBI', 'deep.azw3']);
  // The folder survives a restart, and a rescan finds new books without duplicating old ones.
  await writeFile(join(books, 'Author', 'new.fb2'), 'F');
  const again = new EbooksHost({data, dialogs: {}});
  assert.deepEqual(await again.folder(), {name: 'Books', missing: false});
  assert.equal((await again.library()).length, 4);
  assert.equal(await again.scan(), 0);
});

test('the library folder keeps removed books out, lets go of deleted ones and leaves opened ones alone', async () => {
  let pick;
  const {dir, host} = await setup(async () => ({canceled: false, filePaths: [pick]}));
  const one = join(dir, 'One'), two = join(dir, 'Two');
  await mkdir(one); await mkdir(two);
  await writeFile(join(one, 'a.epub'), 'PK'); await writeFile(join(one, 'b.epub'), 'PK'); await writeFile(join(one, 'c.epub'), 'PK');
  await writeFile(join(two, 'd.epub'), 'PK');
  pick = one; assert.equal((await host.chooseFolder()).added, 3);
  const byName = async () => Object.fromEntries((await host.library()).map(book => [book.name, book]));
  let books = await byName();
  // Removed stays removed on rescans, until the user opens it again.
  assert.equal(await host.remove(books['a.epub'].id), true);
  assert.equal((await byName())['a.epub'], undefined);
  await host.readBook(join(one, 'a.epub'));
  assert.ok((await byName())['a.epub'].openedAt);
  await host.remove((await byName())['a.epub'].id);
  await host.readBook(join(one, 'b.epub'));
  // A never-opened book leaves with its file; an opened one stays, marked missing.
  await rm(join(one, 'b.epub')); await rm(join(one, 'c.epub'));
  books = await byName();
  assert.equal(books['c.epub'], undefined); assert.equal(books['b.epub'].missing, true);
  // A folder that cannot be read (drive unplugged) changes nothing.
  await writeFile(join(one, 'e.epub'), 'PK'); await host.scan();
  await rename(one, join(dir, 'Unplugged'));
  assert.deepEqual(await host.folder(), {name: 'One', missing: true});
  assert.ok((await byName())['e.epub']);
  await rename(join(dir, 'Unplugged'), one);
  // Another folder: its books come in, the old folder's unopened ones go, opened ones stay.
  pick = two; assert.deepEqual(await host.chooseFolder(), {name: 'Two', missing: false, added: 1});
  assert.deepEqual(Object.keys(await byName()).sort(), ['b.epub', 'd.epub']);
  // Cancelling the dialog keeps the folder.
  const cancelled = new EbooksHost({data: host.data, dialogs: {open: async () => ({canceled: true})}});
  assert.equal(await cancelled.chooseFolder(), null);
  assert.equal((await cancelled.folder()).name, 'Two');
  assert.equal(await host.peek('nope').catch(error => error.message), 'That book is no longer in your library.');
});

test('ebooksAgentTools lists files, reads library, and opens books in the reader', async () => {
  const {ebooksAgentTools} = await import('./ebooks-agent-tools.mjs');
  const {dir, host} = await setup();
  const bookPath = join(dir, 'gatsby.epub');
  await writeFile(bookPath, 'PK');
  const opened = [];
  const tools = Object.fromEntries(ebooksAgentTools({
    openInReader: async book => { opened.push(book); },
    host,
    folder: dir,
    allowPcFiles: true,
    approve: async () => true
  }).map(t => [t.name, t]));
  const files = await tools.ebook_files.execute({});
  assert.equal(files.data.files.length, 1);
  assert.equal(files.data.files[0].file, 'gatsby.epub');
  const res = await tools.ebook_open.execute({path: 'gatsby.epub'});
  assert.equal(res.data.opened, true);
  assert.equal(res.data.name, 'gatsby.epub');
  assert.equal(opened.length, 1);
  const lib = await tools.ebook_library.execute({});
  assert.equal(lib.data.count, 1);
  const byId = await tools.ebook_open.execute({library_id: lib.data.books[0].id});
  assert.equal(byId.data.opened, true);
  assert.equal(opened.length, 2);
});

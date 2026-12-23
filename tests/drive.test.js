import test from 'node:test';
import assert from 'node:assert/strict';
import { Drive } from '../js/drive.js';
import { cleanData } from '../js/model.js';
import { ConflictError, Store, copyFolder } from '../js/store.js';
import { fakeDrive } from './fake-drive.js';

const people = (...names) => cleanData({ groomers: names.map((name, i) => ({ id: `p${i}`, name })) });
function setUp(t) {
  const fake = fakeDrive();
  t.mock.method(globalThis, 'fetch', fake.fetch);
  const connect = async (seconds = 3600) => {
    const calls = { reconnects: 0 };
    let life = seconds;
    const drive = new Drive({
      signIn: async () => ({ token: fake.newToken(), seconds: life }),
      askToReconnect: async (d) => { calls.reconnects++; life = 3600; await d.signIn(); },
    });
    await drive.signIn();
    return { drive, calls, folder: await drive.openFolder() };
  };
  return { fake, connect };
}

test('saves to Drive and opens the same data on another device', async (t) => {
  const { fake, connect } = setUp(t);
  const laptop = new Store((await connect()).folder);
  assert.equal(await laptop.load(), null);
  await laptop.save(people('A'));
  await laptop.save(people('A', "Pat O'Neil"));
  const phone = new Store((await connect()).folder);
  assert.deepEqual(await phone.load(), people('A', "Pat O'Neil"));
  assert.deepEqual(fake.names().filter((n) => n === 'data.json' || n === 'Trail Groomer Scheduler').sort(), ['Trail Groomer Scheduler', 'data.json']);
  assert.equal(fake.names().filter((n) => /^data-\d/.test(n)).length, 1);
});

test('a device with old data cannot overwrite a newer change', async (t) => {
  const { connect } = setUp(t);
  const laptop = new Store((await connect()).folder);
  await laptop.save(people('A'));
  const phone = new Store((await connect()).folder);
  await phone.load();
  await laptop.save(people('A', 'B'));
  await assert.rejects(phone.save(people('C')), ConflictError);
  await phone.load();
  await phone.save(people('A', 'B', 'C'));
  // A new device that saw an empty Drive is stopped too.
  await assert.rejects(new Store((await connect()).folder).save(people('Z')), ConflictError);
});

test('asks to reconnect when the sign-in runs out, then finishes the save', async (t) => {
  const { fake, connect } = setUp(t);
  const { folder, calls, drive } = await connect();
  const store = new Store(folder);
  await store.save(people('A'));
  fake.revokeTokens();
  await store.save(people('A', 'B'));
  assert.equal(calls.reconnects, 1);
  assert.equal(drive.expired, false);
  const short = await connect(30);
  assert.equal(short.calls.reconnects, 1);
});

test('a failed read is an error, never an empty schedule', async (t) => {
  const { fake, connect } = setUp(t);
  const { folder } = await connect();
  await new Store(folder).save(people('A'));
  const other = new Store((await connect()).folder);
  fake.failNext(403);
  await assert.rejects(other.load(), /Google Drive could not/);
  fake.failNext(503);
  assert.deepEqual(await other.load(), people('A'));
});

test('copies a folder with its waivers, and can finish a copy that stopped early', async (t) => {
  const { fake, connect } = setUp(t);
  const from = (await connect()).folder; // any folder works as the source
  const source = new Store(from);
  const file = await source.addWaiver({ name: 'Pat' }, 'Waiver 1', new File(['signed'], 'x.pdf'));
  const data = cleanData({ groomers: [{ id: 'a', name: 'Pat', waivers: [{ file }] }] });
  await source.save(data);
  const to = await from.getDirectoryHandle('copy', { create: true });
  fake.failNext(403, (url, method) => method === 'PUT');
  await assert.rejects(copyFolder(from, to));
  assert.equal(await new Store(to).load(), null);
  await copyFolder(from, to);
  const copied = new Store(to);
  assert.deepEqual(await copied.load(), data);
  assert.equal(await (await copied.openWaiver(file)).text(), 'signed');
});

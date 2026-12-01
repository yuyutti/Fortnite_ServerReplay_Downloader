const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

test('saveReplay keeps existing dotted directories and file paths and preserves Buffer bytes', async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-output-fixture-'));
    t.after(() => fs.rm(directory, { recursive: true }));
    const server = http.createServer((request, response) => {
        response.end(request.url === '/header.bin' ? 'fixture header' : 'fixture data');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    const base = 'http://127.0.0.1:' + server.address().port;
    const mock = (file, value) => {
        const modulePath = require.resolve(file);
        require.cache[modulePath] = { exports: value };
    };
    mock('../src/downloadMetadata', async matchId => matchId === 'missing' ? null : {
        FriendlyName: '大会の合成データ', LengthInMS: 123, NetworkVersion: 1, Timestamp: '2026-01-01T00:00:00Z',
        bIsLive: false, bCompressed: false, DataChunks: [{ Id: 'data', Time1: 0, Time2: 1, SizeInBytes: 12 }],
    });
    mock('../src/getDownloadLink', async () => ({
        'header.bin': { readLink: base + '/header.bin', size: 14 },
        'data.bin': { readLink: base + '/data.bin', size: 12 },
    }));
    const { saveReplay, downloadReplay, downloadMetadata } = require('..');
    const matchId = 'a'.repeat(32);
    assert.equal(await downloadMetadata({ matchId: 'missing' }), null);
    assert.equal((await downloadMetadata({ matchId, chunkDownloadLinks: false })).FileSize, undefined);
    assert.equal((await downloadMetadata({ matchId })).DataChunks[0].FileSize, 12);
    const options = { matchId, maxConcurrentDownloads: 2, httpClient: 'fetch' };
    const bytes = await downloadReplay(options);
    const dotted = path.join(directory, 'season.1');
    const normal = path.join(directory, 'season');
    const existing = path.join(directory, 'existing');
    const explicit = path.join(directory, 'explicit.replay');
    await fs.mkdir(dotted);
    await fs.writeFile(existing, 'old');
    const defaultName = 'TournamentMatch_' + matchId + '.replay';
    for (const [outputDir, fileName, expected] of [
        [dotted, 'round.replay', path.join(dotted, 'round.replay')],
        [dotted, undefined, path.join(dotted, defaultName)],
        [normal, undefined, path.join(normal, defaultName)],
        [existing, undefined, existing],
        [explicit, 'ignored.replay', explicit],
    ]) {
        assert.equal(await saveReplay({ ...options, outputDir, fileName }), expected);
        assert.deepEqual(await fs.readFile(expected), bytes);
    }
    assert.deepEqual((await fs.readdir(dotted)).sort(), [defaultName, 'round.replay'].sort());
});

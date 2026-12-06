const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { createServer } = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');
const pointDownloaderAtFixture = require('./fixtures/loopbackConfig.cjs');

const run = promisify(execFile);
const packageEntry = process.env.FORTNITE_DOWNLOADER_TEST_PACKAGE || require.resolve('..');
const matchId = '12345678-1234-1234-1234-123456789abc';
const cleanedMatchId = matchId.replaceAll('-', '');
const defaultName = `TournamentMatch_${cleanedMatchId}.replay`;
const absentMatchId = '00000000000000000000000000000000';
const headerOnlyMatchId = '00000000000000000000000000000001';
const data = Buffer.from([41, 42, 43, 44]);
const header = Buffer.from([7, 8, 9]);
const metadata = {
    ReplayName: 'fixture-replay',
    FriendlyName: '試験',
    LengthInMS: 200,
    NetworkVersion: 100,
    Changelist: 110,
    Timestamp: '2026-01-01T00:00:00Z',
    bIsLive: false,
    bCompressed: false,
    DesiredDelayInSeconds: 0,
    DataChunks: [{ Id: 'data', Time1: 0, Time2: 200, SizeInBytes: data.length }],
    Events: [],
    Checkpoints: [],
};

let temporaryRoot;
let server;
let origin;
let saveReplay;
let downloadMetadata;
let downloadReplay;
let expectedBytes;
let failDataDownload = false;
const chunkCompletionOrder = [];

function replyJson(response, value, contentType = 'application/json') {
    response.setHeader('Content-Type', contentType);
    response.end(JSON.stringify(value));
}

test.before(async () => {
    temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-sdk-test-'));
    server = createServer((request, response) => {
        request.resume();
        if (request.url === '/token') {
            replyJson(response, {
                token_type: 'bearer',
                access_token: 'fixture-token',
                expires_at: new Date(Date.now() + 600_000).toISOString(),
            });
        } else if (request.url === `/metadata/${absentMatchId}.json`) {
            replyJson(response, null, 'application/octet-stream');
        } else if (request.url === `/metadata/${headerOnlyMatchId}.json`) {
            replyJson(response, { ...metadata, DataChunks: undefined, Checkpoints: undefined, Events: undefined },
                'application/octet-stream');
        } else if (request.url === `/metadata/${cleanedMatchId}.json`) {
            replyJson(response, metadata, 'application/octet-stream');
        } else if (request.url?.startsWith('/links/')) {
            replyJson(response, { files: {
                'header.bin': { readLink: `${origin}/header.bin`, size: header.length },
                'data.bin': { readLink: `${origin}/data.bin`, size: data.length },
            } });
        } else if (request.url === '/data.bin') {
            if (failDataDownload) response.statusCode = 404;
            chunkCompletionOrder.push('data');
            response.end(failDataDownload ? undefined : data);
        } else if (request.url === '/header.bin') {
            setTimeout(() => {
                chunkCompletionOrder.push('header');
                response.end(header);
            }, 30);
        } else {
            response.statusCode = 404;
            response.end();
        }
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    origin = `http://127.0.0.1:${server.address().port}`;
    pointDownloaderAtFixture(packageEntry, origin);
    const tempDirectory = test.mock.method(os, 'tmpdir', () => temporaryRoot);
    try {
        ({ saveReplay, downloadMetadata, downloadReplay } = require(packageEntry));
    } finally {
        tempDirectory.mock.restore();
    }
    expectedBytes = await downloadReplay({ matchId: cleanedMatchId, maxConcurrentDownloads: 2 });
    assert.equal(expectedBytes.includes(header), true);
    assert.equal(expectedBytes.includes(data), true);
});

test.after(async () => {
    try {
        if (server?.listening) {
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    } finally {
        if (temporaryRoot) await fs.rm(temporaryRoot, { recursive: true, force: true });
    }
});

test('metadata allows omitted links option, missing link size and absent metadata', async () => {
    const noLinks = await downloadMetadata({ matchId: cleanedMatchId, chunkDownloadLinks: false });
    assert.equal(noLinks.ReplayName, 'fixture-replay');
    assert.equal(Object.hasOwn(noLinks, 'DownloadLink'), false);
    assert.equal(Object.hasOwn(noLinks, 'FileSize'), false);
    assert.equal(Object.hasOwn(noLinks.DataChunks[0], 'FileSize'), false);

    const debugEvents = [];
    const links = await downloadMetadata({ matchId: cleanedMatchId, debugCallback: event => debugEvents.push(event) });
    assert.equal(links.DownloadLink, `${origin}/header.bin`);
    assert.equal(links.FileSize, header.length);
    assert.equal(links.DataChunks[0].FileSize, data.length);
    assert.ok(debugEvents.some(event => event.requestKind === 'download_links' && event.requestedFileCount === 2));
    assert.equal(await downloadMetadata({ matchId: absentMatchId }), null);
    const headerOnly = await downloadMetadata({ matchId: headerOnlyMatchId, chunkDownloadLinks: false });
    for (const field of ['Checkpoints', 'Events', 'DataChunks']) assert.equal(Object.hasOwn(headerOnly, field), false);
    await assert.rejects(downloadMetadata({ matchId: 'metadata-unavailable' }), { code: 404 });
});

test('existing plain and dotted directories accept explicit and default names through the SDK and CLI', async (t) => {
    for (const directoryName of ['season', 'season.1']) {
        const directory = path.join(temporaryRoot, directoryName);
        await fs.mkdir(directory);
        const explicitFile = await saveReplay({ matchId, outputDir: directory, fileName: 'round.replay' });
        assert.equal(explicitFile, path.join(directory, 'round.replay'));
        assert.deepEqual(await fs.readFile(explicitFile), expectedBytes);
        const defaultFile = await saveReplay({ matchId, outputDir: directory });
        assert.equal(defaultFile, path.join(directory, defaultName));
        assert.deepEqual(await fs.readFile(defaultFile), expectedBytes);

        const cliPath = path.join(path.dirname(packageEntry), 'cli.js');
        const { stdout } = await run(process.execPath, ['-e', `
            const [fixtureConfig, sdkEntry, origin, cliPath, matchId, outputDir] = process.argv.slice(1);
            require(fixtureConfig)(sdkEntry, origin);
            process.argv = [process.execPath, cliPath, matchId, outputDir, '--concurrency', '2'];
            require(cliPath);
        `, require.resolve('./fixtures/loopbackConfig.cjs'), packageEntry, origin, cliPath, matchId, directory], {
            env: { ...process.env, TEMP: temporaryRoot, TMP: temporaryRoot, TMPDIR: temporaryRoot },
        });
        assert.ok(stdout.includes(`Saved to: ${defaultFile}`));
        assert.deepEqual((await fs.readdir(directory)).sort(), [defaultName, 'round.replay'].sort());
        assert.deepEqual(await fs.readFile(defaultFile), expectedBytes);
    }
    t.diagnostic(`replay bytes=${expectedBytes.length} sha256=${createHash('sha256').update(expectedBytes).digest('hex')}`);
});

test('existing regular files and new output paths follow the established file and directory rules', async () => {
    const newFile = path.join(temporaryRoot, 'web-output', 'named.replay');
    const existingFile = path.join(temporaryRoot, 'existing-without-extension');
    const newDirectory = path.join(temporaryRoot, 'new-season');
    await fs.writeFile(existingFile, 'old-content');
    const paths = await Promise.all([newFile, existingFile, newDirectory].map(outputDir => saveReplay({
        matchId, outputDir, httpClient: 'fetch', maxConcurrentDownloads: 2,
    })));
    assert.deepEqual(paths, [newFile, existingFile, path.join(newDirectory, defaultName)]);
    for (const file of paths) assert.deepEqual(await fs.readFile(file), expectedBytes);
});

test('download failures preserve existing files and release fragments even when chunks finish out of order', async () => {
    const directory = path.join(temporaryRoot, 'failure-output');
    await fs.mkdir(directory);
    const replayFile = path.join(directory, 'existing.replay');
    const original = Buffer.from('existing completed replay');
    await fs.writeFile(replayFile, original);
    const update = [];
    const diagnostics = [];
    chunkCompletionOrder.length = 0;
    failDataDownload = true;
    try {
        await assert.rejects(saveReplay({ matchId, outputDir: replayFile, maxConcurrentDownloads: 2,
            updateCallback: value => update.push(value), debugCallback: event => diagnostics.push(event),
        }), { code: 404 });
    } finally {
        failDataDownload = false;
    }

    assert.deepEqual(await fs.readFile(replayFile), original);
    assert.deepEqual(await fs.readdir(directory), ['existing.replay']);
    assert.equal(update.at(-1).header.current, 1);
    assert.equal(update.at(-1).dataChunks.current, 0);
    assert.equal(diagnostics.filter(event => event.chunkId === 'data' && event.type === 'http_attempt_retrying').length, 2);
    assert.deepEqual(chunkCompletionOrder, ['data', 'header', 'data', 'data']);
    await assert.rejects(saveReplay({ matchId, outputDir: path.join(replayFile, 'nested.replay') }),
        error => ['ENOTDIR', 'EEXIST'].includes(error.code));
    assert.deepEqual(await fs.readdir(directory), ['existing.replay']);

    chunkCompletionOrder.length = 0;
    await saveReplay({ matchId, outputDir: replayFile, maxConcurrentDownloads: 2 });
    assert.deepEqual(chunkCompletionOrder, ['data', 'header']);
    assert.deepEqual(await fs.readFile(replayFile), expectedBytes);
    assert.deepEqual(await fs.readdir(directory), ['existing.replay']);
});

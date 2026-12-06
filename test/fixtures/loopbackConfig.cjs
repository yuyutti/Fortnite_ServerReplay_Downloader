const { createRequire } = require('node:module');

module.exports = function pointDownloaderAtFixture(packageEntry, origin) {
    const load = createRequire(packageEntry);
    Object.assign(load('./constants'), {
        metaDataUrl: `${origin}/metadata/`,
        baseDataUrl: `${origin}/links/`,
        tokenEndpoint: `${origin}/token`,
        verifyEndpoint: `${origin}/verify`,
        authClientId: 'fixture-client',
        authClientSecret: 'fixture-secret',
    });
};

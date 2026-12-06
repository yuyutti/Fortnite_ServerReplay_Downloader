import { downloadMetadata, downloadReplay, saveReplay } from 'fortnite-serverreplay-downloader';

export async function useDownloader(matchId: string, outputDir: string) {
    const meta = await downloadMetadata({ matchId });
    const noLinks = await downloadMetadata({ matchId, chunkDownloadLinks: false });
    const size: number | undefined = meta?.FileSize;
    const chunkSize: number | undefined = noLinks?.DataChunks?.[0]?.FileSize;
    const chunkUrl: string | undefined = noLinks?.Checkpoints?.[0]?.DownloadLink;
    // @ts-expect-error A missing replay has no ReplayName.
    const name = meta.ReplayName;
    // @ts-expect-error An unlinked response has no file size.
    const requiredSize: number = noLinks?.FileSize;

    const replay: Buffer = await downloadReplay({ matchId, httpClient: 'fetch' });
    const file: string = await saveReplay({
        matchId, outputDir, httpClient: 'needle',
        updateCallback: state => state.header.current,
        debugCallback: event => event.requestedFileCount,
    });
    return { size, chunkSize, chunkUrl, name, requiredSize, replay, file };
}

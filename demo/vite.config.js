import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mergeConfig } from 'vite';
import base from '../vite.config.js';
import { rates } from '../shared/metadata.js';
import songs from './data/songs.json' with { type: 'json' };

const here = import.meta.dirname;

export default mergeConfig(base, {
  resolve: {
    alias: [{ find: /^\.\/tempoClient(?:\.js)?$/, replacement: join(here, 'client.js') }],
  },
  build: { outDir: 'demo/dist' },
  plugins: [{
    name: 'tempo-demo',
    transformIndexHtml(html) {
      return html
        .replace(/<title>.*?<\/title>/, '<title>Tempo · Interactive demo</title>')
        .replace(/<meta name="description".*?>/, '<meta name="description" content="Try Tempo with three sample tracks. Explore release matches, edit cover art and download a tagged MP3.">');
    },
    generateBundle() {
      // Publish only catalog media and fail the build if any choice is missing.
      for (const { id } of songs) {
        const files = [
          'covers/' + id + '.jpg', 'covers/' + id + '-single.jpg', 'thumbnails/' + id + '.jpg',
          ...rates.map(rate => 'audio/' + id + '-' + rate + '.mp3'),
        ];
        for (const fileName of files) {
          this.emitFile({ type: 'asset', fileName, source: readFileSync(join(here, 'assets', fileName)) });
        }
      }
    },
  }],
});

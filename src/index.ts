import 'dotenv/config';
import fs from 'node:fs';
import { MasterClient } from './core/MasterClient.ts';
import { TitleParser } from './modules/parsers/TitleParser.ts';
import { DLsiteSourcer } from './modules/sourcers/DLsiteSourcer.ts';
import { EHentaiSourcer } from './modules/sourcers/EHentaiSourcer.ts';
import { MangaUpdatesSourcer } from './modules/sourcers/MangaUpdatesSourcer.ts';
import { NHentaiSourcer } from './modules/sourcers/NHentaiSourcer.ts';
import { MangaDexSourcer } from './modules/sourcers/MangaDexSourcer.ts';
import { SynopsisTranslator } from './modules/normalizers/SynopsisTranslator.ts';

async function main() {
  const master = new MasterClient(new TitleParser());
  master.registerSourcer(new DLsiteSourcer({ minDelayMs: 800 }));
  master.registerSourcer(new EHentaiSourcer({ minDelayMs: 1500 }));
  master.registerSourcer(new MangaUpdatesSourcer({ minDelayMs: 600 }));
  master.registerSourcer(new NHentaiSourcer({ minDelayMs: 600 }));
  master.registerSourcer(new MangaDexSourcer({ minDelayMs: 400 }));
  master.setTranslator(new SynopsisTranslator());

  const inputArg = process.argv.slice(2).join(' ').trim();
  const sampleInput =
    inputArg || '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital]';

  console.log(`Registered Sourcers: ${master.getRegisteredSourcers().join(', ')}`);
  console.log(`Input: ${sampleInput}\n`);

  const isLocalArchive = fs.existsSync(sampleInput) && /\.(cbz|zip)$/i.test(sampleInput);
  const metadata = isLocalArchive
    ? await master.processFile(sampleInput)
    : await master.process(sampleInput);

  console.log(JSON.stringify(metadata, null, 2));
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});

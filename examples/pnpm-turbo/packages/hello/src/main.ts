import { lines } from './hello.ts';

for (const line of lines(process.argv.slice(2))) console.log(line);

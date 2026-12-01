import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 자식이 결과를 싣는 줄의 머리. 그 앞의 출력(진행 로그)은 사람이 보라고 흘려보낸다 */
export const RESULT_PREFIX = 'RESULT ';

/**
 * eval 조각을 **새 프로세스에서** 돌리고 결과 줄을 돌려준다.
 *
 * 같은 프로세스에서 돌연변이를 넣으면 이미 읽힌 모듈이 캐시에 남아 바뀐 파일을 보지 않는다.
 * 자식은 매번 처음부터 읽는다. 자식의 표준 오류는 그대로 흘려 진행을 볼 수 있게 한다.
 */
export function runChild(args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'pnpm',
      ['exec', 'tsx', '--conditions=react-server', '--env-file-if-exists=../../.env', 'eval/run-part.ts', ...args],
      { cwd: webRoot, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      const line = out.split('\n').reverse().find((l) => l.startsWith(RESULT_PREFIX));
      if (code !== 0 || !line) {
        reject(new Error(`eval 자식이 결과 없이 끝났다(종료 ${code})\n${out.slice(-2000)}`));
        return;
      }
      resolve(line.slice(RESULT_PREFIX.length));
    });
  });
}

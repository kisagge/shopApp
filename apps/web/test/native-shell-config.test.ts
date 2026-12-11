import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';

/** 저장소 뿌리 — apps/web 에서 두 칸 위 */
const ROOT = join(process.cwd(), '..', '..');
const read = (path: string) => readFileSync(path, 'utf8');

/**
 * 네이티브 셸 설정.
 *
 * `apps/mobile` 에는 검사가 하나도 없었다. 그 폴더에는 화면이 없어서 —
 * 껍데기가 배포된 웹앱을 불러올 뿐이라 — 볼 것이 없어 보인다. 그런데
 * **거기에 안전 속성이 몇 개 있고, 그것들은 눈으로만 지켜지고 있었다.**
 *
 * 웹뷰에는 주소창이 없다. 평문으로 열어 두면 중간에서 응답을 바꿔치기해도
 * 사용자가 알아챌 방법이 전혀 없다 — 브라우저라면 자물쇠가 없는 것으로
 * 보이겠지만 앱에서는 아무 표시도 없다.
 *
 * 개발 중에는 실기기에서 내 컴퓨터를 봐야 하므로 평문이 필요하다. 그래서
 * **주소가 http 일 때만** 켠다. 이 파일은 그 규칙이 유지되는지 본다.
 */

const KEEP = { ...process.env };

beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  process.env = { ...KEEP };
});

/** 환경을 바꿔 설정을 다시 읽는다 — 모듈이 최상위에서 env 를 읽기 때문이다 */
async function configWith(serverUrl?: string) {
  if (serverUrl === undefined) delete process.env['CAP_SERVER_URL'];
  else process.env['CAP_SERVER_URL'] = serverUrl;
  vi.resetModules();
  return (await import('../../mobile/capacitor.config')).default;
}

describe('기본값 — 아무것도 안 주면', () => {
  it('배포된 웹앱을 https 로 불러온다', async () => {
    const config = await configWith();
    expect(config.server?.url).toMatch(/^https:\/\//);
  });

  it('평문을 허용하지 않는다', async () => {
    // 웹뷰에는 주소창이 없다. 여기가 true 로 굳으면 아무도 못 알아챈다.
    const config = await configWith();
    expect(config.server?.cleartext).toBe(false);
  });

  it('안드로이드 기본 스킴이 https 다', async () => {
    const config = await configWith();
    expect(config.server?.androidScheme).toBe('https');
  });

  it('배포 빌드에서 웹뷰 디버거를 열어 두지 않는다', async () => {
    // 켜 두면 USB 로 연결한 누구든 앱의 웹뷰를 들여다볼 수 있다
    const config = await configWith();
    expect(config.android?.webContentsDebuggingEnabled).toBe(false);
  });
});

describe('시작 화면', () => {
  /**
   * 셸은 화면을 **네트워크로** 받아 온다. 그 사이를 비워 두면 흰 화면이고,
   * 사용자는 앱이 멈춘 줄 안다.
   */
  const splash = async () =>
    (await configWith()).plugins?.['SplashScreen'] as Record<string, unknown> | undefined;

  it('설정이 있다', async () => {
    expect(await splash()).toBeTruthy();
  });

  it('스스로 내려가는 상한이 있다', async () => {
    /*
     * **여기가 이 설정에서 가장 위험한 자리다.** autoHide 를 끄면 내리는
     * 일이 전적으로 웹에 달리는데, 웹뷰가 아예 못 뜨면 시작 화면이 영원히
     * 남는다 — 앱이 죽은 것과 구분되지 않는다.
     */
    const s = await splash();
    expect(s?.['launchAutoHide']).toBe(true);
    expect(s?.['launchShowDuration']).toBeGreaterThanOrEqual(3_000);
  });

  it('웹앱과 같은 배경색이다 — 이음매가 보이면 안 된다', async () => {
    // packages/ui 의 --color-n-0. 웹 manifest 의 background_color 와도 같다.
    expect((await splash())?.['backgroundColor']).toBe('#fefdfc');
  });

  it('웹이 화면을 그린 뒤 직접 내린다', () => {
    const bridge = read(join(ROOT, 'packages', 'native', 'src', 'index.ts'));
    expect(bridge).toContain('SplashScreen');
    expect(bridge).toContain('hideSplash');
  });

  it('오프라인 화면도 스스로 내린다', () => {
    /*
     * 이 화면이 뜨는 상황은 웹앱이 못 온 상황이다. 웹이 내려 주기를 기다리면
     * 상한이 지날 때까지 할 말이 시작 화면에 가려 안 보인다.
     */
    expect(read(join(ROOT, 'apps', 'mobile', 'www', 'index.html'))).toContain('SplashScreen');
  });
});

describe('개발 중 주소를 줄 때', () => {
  it('https 주소를 주면 평문은 그대로 막힌다', async () => {
    const config = await configWith('https://staging.example.test');
    expect(config.server?.url).toBe('https://staging.example.test');
    expect(config.server?.cleartext).toBe(false);
  });

  it('http 주소를 줄 때만 평문이 열린다', async () => {
    /*
     * 실기기에서 내 컴퓨터를 보려면 필요하다. **주소를 http 로 대놓고 줄
     * 때만** 열리고, 그 외에는 절대 안 열린다는 것이 규칙이다.
     */
    const config = await configWith('http://192.168.0.10:3000');
    expect(config.server?.url).toBe('http://192.168.0.10:3000');
    expect(config.server?.cleartext).toBe(true);
  });

  it('평문 여부는 주소에서 나온다 — 따로 켜는 스위치가 없다', async () => {
    // 스위치가 따로 있으면 주소는 https 인데 평문이 열린 상태가 만들어진다
    const source = (await import('node:fs')).readFileSync(
      new URL('../../mobile/capacitor.config.ts', import.meta.url),
      'utf8',
    );
    expect(source).toContain("cleartext: serverUrl.startsWith('http://')");
  });
});

/**
 * 망이 바뀐 것을 웹뷰가 알아채는가.
 *
 * **비행기 모드로 완전히 끊어 놓고 실기기에서 재 봤더니**, 웹뷰 안에서는
 * `navigator.onLine` 이 그대로 `true` 였고 online/offline 이벤트가 한 개도
 * 오지 않았다. 안드로이드 웹뷰의 망 감지기는 ACCESS_NETWORK_STATE 가
 * 있어야 도는데 그것이 빠져 있었다.
 *
 * 이게 없으면 **오프라인 화면이 걸어 둔 자동 복구가 죽는다.**
 * `www/index.html` 은 "연결이 돌아오면 스스로 들어간다" 며 online 을
 * 듣고 있는데 그 이벤트가 영영 안 온다. 끊긴 채로 단추를 눌렀을 때
 * 흔들어 주는 갈래도 `navigator.onLine === false` 를 보므로 함께 죽는다.
 * 화면에는 아무 표시도 없어서, 죽어 있다는 것을 아무도 모른다.
 *
 * 한 번은 더 나쁘게 나왔다 — 와이파이에서 LTE 로 넘어간 뒤 웹뷰만
 * 이름을 못 풀었고 앱을 다시 띄울 때까지 그대로였다.
 */
describe('웹뷰가 망 변화를 알아챌 수 있는가', () => {
  const manifest = () =>
    read(join(ROOT, 'apps', 'mobile', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'));

  it('ACCESS_NETWORK_STATE 를 요구한다', () => {
    expect(manifest()).toContain('android.permission.ACCESS_NETWORK_STATE');
  });

  /**
   * 권한을 넣는 이유가 **오프라인 화면의 자동 복구**이므로, 그 화면이
   * 여전히 그 이벤트에 기대고 있는지도 함께 본다. 한쪽만 남으면 권한은
   * 쓸데없는 것이 되고, 반대면 복구가 다시 죽는다.
   */
  it('오프라인 화면이 그 이벤트로 스스로 돌아온다', () => {
    const offline = read(join(ROOT, 'apps', 'mobile', 'www', 'index.html'));
    expect(offline).toMatch(/addEventListener\(\s*'online'/);
    expect(offline).toContain('navigator.onLine');
  });

  /**
   * 위치나 기기 식별자까지 딸려 들어가지 않는지 본다. 권한은 한 번 늘면
   * 아무도 다시 안 줄인다.
   */
  it('연결 상태 말고 다른 것을 읽지 않는다', () => {
    const text = manifest();
    for (const 넘치는것 of [
      'ACCESS_FINE_LOCATION',
      'ACCESS_COARSE_LOCATION',
      'READ_PHONE_STATE',
      'ACCESS_WIFI_STATE',
    ]) {
      expect(text, 넘치는것).not.toContain(넘치는것);
    }
  });
});

/**
 * 기기에 남는 것.
 *
 * 셸은 로그인 응답의 토큰을 Preferences 에 넣어 둔다 — 웹뷰가 쿠키를 잃어도 로그인이
 * 유지되게 하려고 만든 길이다(@shop/native). 안드로이드에서 그것은 SharedPreferences
 * 파일이고, **백업이 켜져 있으면 그 파일이 구글 백업에 올라간다.** 복원하는 기기로
 * 함께 내려가니, 남의 기기에서 되살아나는 자격증명이 된다.
 *
 * Capacitor 의 기본 manifest 가 `allowBackup="true"` 로 시작하고, 이 앱은 그것을 그대로
 * 두고 있었다. 이 앱이 기기에 남기는 것은 그 토큰뿐이라 백업을 껐을 때 잃는 것이 없다.
 */
describe('기기에 남는 것', () => {
  const manifestText = () =>
    read(join(ROOT, 'apps', 'mobile', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'));

  it('백업에 앱 데이터를 올리지 않는다', () => {
    expect(manifestText()).toContain('android:allowBackup="false"');
    expect(manifestText()).not.toContain('android:allowBackup="true"');
  });

  it('백업을 끄는 까닭이 아직 남아 있다 — 토큰을 기기에 둔다', () => {
    /*
     * 이 쌍이 깨지는 길은 둘이다. 토큰을 더 이상 기기에 두지 않게 되면 이 설정의 까닭이
     * 없어지고(그래도 끈 채로 두면 되지만 주석이 거짓이 된다), 반대로 저장소를 바꾸면
     * 끈 것이 모자랄 수 있다. 둘 다 사람이 다시 생각해야 하는 자리라 여기서 묶어 둔다.
     */
    const bridge = read(join(ROOT, 'packages', 'native', 'src', 'index.ts'));
    expect(bridge).toContain('Preferences');
    expect(bridge).toMatch(/const TOKEN_KEY = '[^']+'/);
  });
});

/**
 * 안전 저장소 — 바깥에서 온 사실 셋을 못 박는다.
 *
 * 세션 토큰을 평문(`UserDefaults`·SharedPreferences)에서 키체인으로 옮겼다. 그 길은 우리
 * 코드가 아니라 **플러그인과의 약속** 위에 서 있고, 약속이 어긋나면 셋 다 조용하다.
 *
 * 1. 셸이 플러그인을 싣지 않으면 브릿지는 말없이 평문 자리로 돌아간다(그게 설계다)
 * 2. 등록 이름이 다르면 브릿지가 영원히 못 찾는다 — 역시 평문 자리로 돌아간다
 * 3. 키체인 접근성 숫자가 틀리면 **동작은 멀쩡한데 백업으로 토큰이 새 기기에 따라간다**
 *
 * 셋 중 어느 것도 화면에 나타나지 않는다. 그래서 여기서 본다.
 */
describe('안전 저장소', () => {
  const PLUGIN = '@aparajita/capacitor-secure-storage';
  const installed = (...parts: string[]) =>
    read(join(ROOT, 'apps', 'mobile', 'node_modules', ...PLUGIN.split('/'), ...parts));
  const bridgeSource = () => read(join(ROOT, 'packages', 'native', 'src', 'index.ts'));

  it('셸이 플러그인을 싣는다', () => {
    const manifest = JSON.parse(read(join(ROOT, 'apps', 'mobile', 'package.json'))) as {
      dependencies: Record<string, string>;
    };
    // 판을 정확히 박는다 — 이 저장소의 방식이고, 바뀌면 아래 숫자도 다시 봐야 한다
    expect(manifest.dependencies[PLUGIN]).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('브릿지가 찾는 이름으로 등록된다', () => {
    // 플러그인이 스스로 붙이는 이름이다. 우리가 고를 수 없고, 다르면 못 찾는다.
    expect(installed('dist', 'esm', 'index.js')).toContain("registerPlugin('SecureStorage'");
    expect(bridgeSource()).toContain('Plugins?.SecureStorage');
  });

  it('이 기기에서만 쓰는 접근성 값을 쓴다', () => {
    /*
     * **여기가 틀려도 앱은 잘 돈다.** 로그인도 되고 재실행에도 유지된다 — 다만 암호화 백업
     * 으로 토큰이 새 기기에 따라간다. 자리를 옮긴 뜻이 반만 남는 것이고, 기기를 둘 꺼내
     * 복원해 보기 전에는 알 수가 없다.
     *
     * 열거형을 들여오려면 패키지를 import 해야 해서(브릿지는 의존성 0개다) 숫자로 적는다.
     * 그 숫자를 설치된 타입 선언에서 읽어 와 맞춘다.
     */
    const declared = /whenUnlockedThisDeviceOnly = (\d+)/.exec(installed('dist', 'esm', 'definitions.d.ts'));
    expect(declared, '플러그인이 그 선택지를 더 이상 주지 않는다').not.toBeNull();

    const used = /const KEYCHAIN_THIS_DEVICE_ONLY = (\d+);/.exec(bridgeSource());
    expect(used, '브릿지가 그 값을 쓰지 않는다').not.toBeNull();
    expect(used![1]).toBe(declared![1]);
  });

  it('iCloud 키체인으로 내보내지 않는다', () => {
    // 동기화를 켜면 같은 계정의 다른 기기에서 토큰이 되살아난다
    expect(bridgeSource()).toContain('const NO_ICLOUD_SYNC = false');
  });

  it('네이티브 프로젝트 셋에 등록돼 있다', () => {
    /*
     * `cap sync` 가 쓰는 파일들이다. 의존성만 올리고 sync 를 안 돌리면 **웹은 플러그인이
     * 있다고 믿는데 앱에는 없는** 상태가 된다 — 브릿지가 못 찾아 평문 자리로 돌아가므로
     * 오류 하나 없이 조용히 예전으로 간다.
     */
    expect(read(join(ROOT, 'apps', 'mobile', 'ios', 'App', 'CapApp-SPM', 'Package.swift')))
      .toContain('AparajitaCapacitorSecureStorage');
    for (const file of [
      ['android', 'app', 'capacitor.build.gradle'],
      ['android', 'capacitor.settings.gradle'],
    ]) {
      expect(read(join(ROOT, 'apps', 'mobile', ...file)), file.join('/'))
        .toContain('aparajita-capacitor-secure-storage');
    }
  });

  it('셸이 실제로 내놓는 메서드를 부른다', () => {
    /*
     * **기기에 넣어 보고 나서야 알았다.** 패키지 문서의 `getItem`·`set`·`removeItem` 은
     * 그 패키지의 **JS 층**에 있고, 우리 번들에는 그 층이 없다(브릿지는 의존성 0개다).
     * 셸이 웹뷰에 주입하는 것은 네이티브가 `@PluginMethod` 로 내놓은 `internal*` 뿐이다.
     *
     * 없는 함수를 부르면 우리 try/catch 가 삼키고 **평문 자리로 되돌아간다** — 로그인은
     * 그대로 되므로 눌러 보는 것으로는 알 수 없다. 실제로 그랬고, 기기의 평문 파일에
     * 토큰 키가 그대로 남아 있는 것으로 드러났다.
     *
     * 다른 플러그인들이 멀쩡했던 것은 그쪽 네이티브 이름이 마침 문서와 같아서였다.
     */
    const android = read(
      join(ROOT, 'apps', 'mobile', 'node_modules', PLUGIN.split('/')[0]!, PLUGIN.split('/')[1]!,
        'android', 'src', 'main', 'java', 'com', 'aparajita', 'capacitor', 'securestorage', 'SecureStorage.java'),
    );
    const bridge = bridgeSource();

    /*
     * 안전 저장소를 감싸는 자리만 본다. 평문 쪽(`plainStore`)은 Capacitor Preferences 를
     * 쓰는데 그쪽 네이티브 이름은 마침 `get`·`set`·`remove` 다 — 파일 전체를 보면 그것이
     * 걸려서, 고장이 아닌 곳에서 진다(처음에 그렇게 졌다).
     */
    const body = /const secureStore = \(\)[\s\S]*?\n\};/.exec(bridge)?.[0] ?? '';
    expect(body, 'secureStore 를 못 찾았다').not.toBe('');

    for (const method of ['internalGetItem', 'internalSetItem', 'internalRemoveItem']) {
      expect(android, `네이티브가 ${method} 를 더 이상 내놓지 않는다`).toContain(method);
      expect(body, `브릿지가 ${method} 를 부르지 않는다`).toContain(`plugin.${method}(`);
    }
    // JS 층의 이름을 다시 부르면 조용히 평문으로 돌아간다
    for (const sugar of ['plugin.getItem(', 'plugin.set(', 'plugin.removeItem(']) {
      expect(body, `${sugar} 는 웹 번들에 없는 층이다`).not.toContain(sugar);
    }
  });

  it('키 접두사가 패키지가 쓰는 것과 같다', () => {
    /*
     * 접두사도 JS 층이 하던 일이다. 다른 접두사를 쓰면 저장은 되지만 나중에 누가 패키지를
     * 제대로 들여왔을 때 **같은 값을 못 찾는다** — 그때도 조용히 로그아웃으로 보인다.
     */
    const base = read(
      join(ROOT, 'apps', 'mobile', 'node_modules', PLUGIN.split('/')[0]!, PLUGIN.split('/')[1]!,
        'dist', 'esm', 'base.js'),
    );
    const declared = /this\.prefix = '([^']+)'/.exec(base);
    expect(declared, '패키지가 접두사를 더 이상 그렇게 두지 않는다').not.toBeNull();

    const used = /const SECURE_KEY = `([^$]*)\$\{TOKEN_KEY\}`/.exec(bridgeSource());
    expect(used, '브릿지가 접두사를 붙이지 않는다').not.toBeNull();
    expect(used![1]).toBe(declared![1]);
  });

  it('평문 자리도 아직 쓴다 — 옮기고 지우기 위해서다', () => {
    /*
     * 이미 로그인해 둔 사람의 토큰이 거기 있다. 평문 쪽을 통째로 지우면 그 사람들은 플러그인
     * 이 실린 날 로그아웃되고 사본은 남는다.
     */
    expect(bridgeSource()).toContain('Plugins?.Preferences');
  });
});

/**
 * iOS 에서 가장자리를 밀어 뒤로 가기.
 *
 * **시뮬레이터에서 아무 일도 안 했다.** 상품 상세를 열고 왼쪽 끝에서 밀어도
 * 화면이 그대로였다. 안드로이드의 뒤로 가기 버튼은 웹 쪽에서 다루는데,
 * iOS 의 대응물인 밀기 제스처는 WKWebView 설정이라 웹에서 손댈 수 없다.
 *
 * Capacitor 는 이것을 설정 파일로 열어 두지 않는다. 그래서 `AppDelegate` 가
 * 웹뷰가 올라온 뒤 켠다. 한 줄이라 지우기도 쉽고, 지우면 **아무 오류 없이
 * 조용히 예전으로 돌아간다** — 시뮬레이터를 띄워 밀어 보기 전에는 모른다.
 * 그래서 여기서 지킨다.
 */
describe('iOS 밀기 뒤로가기', () => {
  const appDelegate = () =>
    read(join(ROOT, 'apps', 'mobile', 'ios', 'App', 'App', 'AppDelegate.swift'));

  it('웹뷰에 밀기 제스처를 켠다', () => {
    expect(appDelegate()).toContain('allowsBackForwardNavigationGestures = true');
  });

  /**
   * 켜는 자리가 중요하다. 웹뷰는 화면이 올라온 뒤에 생기므로, 실행 직후에
   * 켜려 하면 아직 없는 것을 만지게 되어 조용히 아무 일도 안 한다.
   */
  it('웹뷰가 화면에 올라온 뒤에 켠다', () => {
    expect(appDelegate()).toContain('capacitorViewDidAppear');
  });
});


/**
 * 큰 판을 건너 올린 tar 의 까닭.
 *
 * 예전에는 "올려 보고 확인할 자리가 게이트에 없다" 를 까닭으로 tar·glob 권고를 면제에 두었다. 그래서
 * `cap sync` 를 문지기 단계로 넣어 확인할 자리를 만들었고(3초다), **tar 는 그 길을 지나므로 큰 판을
 * 건너 올려 권고 열일곱을 지웠다.** glob 은 그 뒤 rimraf 가 14 를 받게 되어 면제 없이 올렸다.
 *
 * **그 판단은 CLI 의 판이 바뀌면 조용히 달라진다** — tar 를 쓰는 자리가 늘거나 남의 아카이브를 풀기
 * 시작하면 적어 둔 까닭이 거짓이 된다. 그래서 여기서 센다.
 */
describe('큰 판을 건너 올린 tar 의 까닭', () => {
  /** 깔려 있는 @capacitor/cli 의 dist — 판이 바뀌어도 해석으로 찾는다 */
  const DIST = join(
    dirname(createRequire(import.meta.url).resolve('@capacitor/cli/package.json', {
      paths: [join(ROOT, 'apps', 'mobile')],
    })),
    'dist',
  );

  const jsFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return jsFiles(full);
      return entry.name.endsWith('.js') ? [full] : [];
    });

  /** 그 글자가 든 파일들 — dist 기준 경로로 */
  const importing = (needle: string) =>
    jsFiles(DIST)
      .filter((file) => read(file).includes(needle))
      .map((file) => relative(DIST, file).split(sep).join('/'))
      .sort();

  it('CLI 의 dist 를 실제로 읽었다 — 못 읽으면 아래가 전부 헛돈다', () => {
    expect(jsFiles(DIST).length).toBeGreaterThan(20);
    expect(importing("require(\"tar\")").length).toBeGreaterThan(0);
  });

  /**
   * tar 를 큰 판 건너 올린 쪽의 까닭이다. **쓰는 자리가 하나**라서 동기화가 지나면 전부 지난다.
   */
  it('tar 로 하는 일은 extract 한 번이고, 푸는 것은 CLI 가 싣고 온 아카이브뿐이다', () => {
    expect(importing("require(\"tar\")")).toEqual(['util/spm.js', 'util/template.js']);

    const calls = jsFiles(DIST).flatMap((file) =>
      [...read(file).matchAll(/extract(?:Template)?\)?\(\{?\s*(?:file:\s*)?([A-Za-z_][\w.]*)/g)].map(
        (m) => m[1]!,
      ),
    );
    expect(calls.length, '푸는 자리를 하나도 못 찾았다').toBeGreaterThan(3);

    /*
     * 넘기는 이름은 전부 **CLI 자신의 자산 폴더**에서 온다. 대개는 그 자리에서 `config.cli.assets…`
     * 를 그대로 넘기고, 셋만 지역 이름을 지나는데 그 셋도 같은 폴더에서 만든 것이다 — 아래에서
     * 만드는 줄까지 못 박는다. 남이 만든 아카이브를 푸는 자리가 하나도 없다는 것이, 이 권고
     * 무리(PAX 헤더 위조·경로 덮어쓰기)를 두고 볼 수 있었던 까닭이기도 하다.
     */
    const locals = [...new Set(calls)].filter((name) => !name.startsWith('config.cli.assets'));
    expect(locals.sort(), '자산 폴더 밖에서 온 아카이브를 푸는 자리가 생겼다').toEqual([
      'archivePath', 'spmTemplate', 'src',
    ]);

    const everything = jsFiles(DIST).map(read).join('\n');
    expect(everything, 'archivePath 가 자산 폴더에서 오지 않는다').toMatch(
      /const archivePath = .*config\.cli\.assetsDirAbs/,
    );
    expect(everything, 'spmTemplate 이 자산 폴더에서 오지 않는다').toMatch(
      /const spmTemplate = .*config\.cli\.assetsDirAbs/,
    );
    // `src` 는 extractTemplate 자신의 매개변수다 — 넘기는 쪽이 위의 이름들이다
    expect(read(join(DIST, 'util', 'template.js'))).toMatch(/function extractTemplate\(src,/);
  });
});

describe('동기화 단계', () => {
  /**
   * **문지기가 네이티브를 고쳐 쓰지는 않는다.**
   *
   * 동기화 단계는 `cap sync` 다 — 웹 산출물을 네이티브 폴더로 **복사**하고 플러그인을 맞춘다.
   * `cap migrate` 는 그와 달리 네이티브 프로젝트 파일을 **고쳐 쓴다**(Gradle·Podfile·설정). 그것이
   * 문지기 길에 들어오면 사람이 손으로 맞춰 둔 셸을 기계가 덮고, 그 변경은 커밋되지 않은 채
   * 드리프트 검사만 울린다.
   *
   * 이 자리를 재는 그물이 없었다. 돌연변이는 적혀 있었는데(`sync-gate` 의 "cap migrate 를
   * 부르기 시작하면 진다") **살아남는 줄 아무도 몰랐다** — 묶음을 전부 돌려 보고 알았다.
   */
  it('모바일 묶음의 스크립트는 네이티브를 고쳐 쓰지 않는다', () => {
    const scripts: Readonly<Record<string, string>> =
      (JSON.parse(read(join(ROOT, 'apps', 'mobile', 'package.json'))) as { scripts?: Record<string, string> })
        .scripts ?? {};

    expect(Object.keys(scripts).length, '스크립트를 하나도 못 읽었다').toBeGreaterThan(0);
    expect(scripts['sync'], '동기화는 cap sync 하나다').toBe('cap sync');

    const rewriting = Object.entries(scripts)
      .filter(([, command]) => /cap\s+(?:migrate|add|update)\b/.test(command))
      .map(([name, command]) => `${name}: ${command}`);

    expect(
      rewriting,
      `네이티브를 고쳐 쓰는 스크립트가 있다:\n${rewriting.join('\n')}\n` +
        '문지기가 밟는 길에서 네이티브 파일이 기계로 덮이면, 손으로 맞춘 셸이 조용히 사라진다.',
    ).toEqual([]);
  });
});

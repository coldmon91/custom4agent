# Pi 확장 테스트 추가 및 실행

확장 소스는 `pi-agent/extensions/<확장명>/`에, 테스트는 `pi-agent/tests/<확장명>/`에 둔다.
기존 테스트를 실행하거나 새 테스트를 추가할 때 이 구조를 따른다.

## 테스트 추가

테스트 파일을 대응하는 확장 이름의 폴더에 만든다.
예를 들어 `pi-agent/extensions/progress-status/working-goal.ts`의 테스트 위치는 `pi-agent/tests/progress-status/working-goal.test.ts`다.
테스트에서는 확장 소스의 상대 경로를 가져온다.

```ts
import { WorkingGoal } from "../../extensions/progress-status/working-goal.ts";
```

## 테스트 실행

저장소 루트에서 전체 TypeScript·MJS 테스트를 실행한다.

```sh
node --test "pi-agent/tests/**/*.test.ts" "pi-agent/tests/**/*.test.mjs"
```

특정 테스트 파일만 확인하려면 경로를 지정한다.

```sh
node --test pi-agent/tests/progress-status/working-goal.test.ts
```

Hooks 확장은 패키지 스크립트도 사용할 수 있다.

```sh
npm test --prefix pi-agent/extensions/hooks
```

## 실행 환경

테스트가 확장 패키지 의존성을 가져오는데 `ERR_MODULE_NOT_FOUND`가 발생하면 해당 확장의 `package.json`에 선언된 의존성을 설치한 뒤 다시 실행한다.

```sh
npm install --prefix pi-agent/extensions/ask-user
```

Hooks 테스트는 `/bin/sh`와 자식 프로세스에서 실행 가능한 `pi` 명령을 사용하는 통합 테스트를 포함한다.
이 환경이 없는 경우 관련 테스트 실패를 확장 코드나 테스트 경로의 문제로 단정하지 말고 실행 환경을 먼저 확인한다.

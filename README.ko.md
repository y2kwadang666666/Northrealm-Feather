<div align="center">

# 北境靈羽 (北境灵羽)

### NORTHREALM FEATHER

**생각을 가볍게, 더 멀리.**

**有限算力，无限思想。**
*Limited computing power. Unlimited imagination.*

`오픈 소스` · `경량` · `리소스 효율` · `로컬 모델 우선`

</div>
<p>
  <img alt="License" src="https://img.shields.io/badge/License-Apache--2.0-blue.svg">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-%3E%3D22-purple.svg">
  <img alt="Dependencies" src="https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg">
  <img alt="Deployment" src="https://img.shields.io/badge/Deployment-Portable-blueviolet.svg">
  <img alt="GUI" src="https://img.shields.io/badge/GUI-Built--in-orange.svg">
  <img alt="Models" src="https://img.shields.io/badge/Models-OpenAI--compatible-green.svg">
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="Download" src="https://img.shields.io/badge/Download-v0.1.0--dev%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>


[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

---

<div align="center">

### 작고 깨끗하며, 순수하고 빠른 포터블 에이전트를 찾고 있다면 — Feather를 써 보세요.

</div>

## 스크린샷

| 새 대화 | 대화 |
|---|---|
| ![새 대화](docs/screenshots/en/01-new-chat.png) | ![대화](docs/screenshots/en/02-conversation.png) |

| 설정 | 모델 전환 |
|---|---|
| ![설정](docs/screenshots/en/03-settings.png) | ![모델 전환](docs/screenshots/en/04-model-menu.png) |

---

**당신이 이미 가진 소비자용 GPU를 위해 설계되었습니다.** 북경령우는 데이터센터가 아니라
집에 있는 평범한 데스크톱을 대상으로 한 범용 **Agent Harness**입니다: **8~12 GB VRAM**,
**저정밀도 양자화 모델**(Q4/Q5/Q8), **저정밀도 KV 캐시**, **작은 KV 캐시**
(명목상 128K가 아니라 실제로 쓰는 4K~8K 컨텍스트). 모든 것이 이 제약 안에서 단 하나의
목표를 향해 조정됩니다: **속도**. 모델 독립성은 그대로 유지되어 로컬이든 클라우드든 어떤
OpenAI 호환 엔드포인트에도 연결되지만, 보급형 하드웨어에서 로컬 모델을 돌리는 것이
주요 설계 목표이며 나중에 덧붙인 기능이 아닙니다.

**순수함은 설계에서 나옵니다.** 애플리케이션 의존성 제로, `npm install` 없음, 웹 프레임워크
없음, Electron 없음, 데이터베이스 상주 프로세스 없음, 컨테이너 없음, 설치 프로그램 없음,
레지스트리 기록 없음, PATH 수정 없음. 제품 전체가 하나의 폴더이며 즉시 시작됩니다:
버전이 고정된 내장 Node.js 런타임과 순수한 JavaScript 본체뿐입니다. 그 외에는 아무것도
없습니다 — 플러그인 없음, 텔레메트리 없음, 백그라운드 서비스 없음.


## 핵심 기능

- **독립적 Agent 코어.** 스트리밍, 도구 실행, 작업 상태 관리가 포함된 완전한 모델 호출 루프입니다 — 외부 Agent 프레임워크가 필요하지 않습니다.
- **모델 독립.** 어떤 OpenAI 호환 모델 엔드포인트(로컬 또는 클라우드)와도 동작하며, 로컬 모델은 사후에 덧붙인 기능이 아니라 일급 사용 사례입니다.
- **작업 위임(delegate_task).** 복잡한 업무를 격리된 컨텍스트에서 실행되는 하위 작업으로 분해하여, 단일 윈도우가 무관한 세부 사항으로 채워지지 않도록 합니다. 하위 작업은 부모 작업의 권한, 취소 신호, 예산을 상속하고 결과를 부모로 전달합니다.
- **어텐션 제어.** 모든 모델 요청은 하나의 통합 컨텍스트 빌더를 통과하며, 토큰 예산을 적용하고 사용자의 목표와 제약을 보호하며, 반복된 도구 출력을 압축합니다 — 그리고 결정론적 절감이 예산을 충족하지 못할 때에만 의미적 요약으로 폴백합니다.
- **신뢰할 수 있는 실행.** 7 상태 작업 모델, 부작용 안전한 복구(미정산된 도구 호출은 절대 맹목적으로 재실행하지 않음), 자식 프로세스 트리를 종료하는 취소, 그리고 실행 전에 위험한 명령을 거부하는 명령 정책.
- **세션 영속화.** 세션은 부가 전용(append-only) 이벤트 로그로 저장됩니다. 작업은 중단 후에도 복구할 수 있으며, 완료된 작업은 보존됩니다.
- **휴대용 배포.** Node.js 런타임이 번들된 단일 폴더입니다. 설치 프로그램이 없고, 패키지 관리자가 필요 없으며, 관리자 권한이 필요하지 않습니다.

## 빠른 시작

Feather는 휴대용 프로그램으로 제공됩니다. 릴리스 아카이브를 다운로드하고 압축을 푼 뒤 `Start-GUI.cmd`(Windows) 또는 `node app/cli/main.mjs`(Node.js 22+가 이미 설치된 경우)를 실행하세요:

```
node app/cli/main.mjs doctor                       # 런타임, 구성, 사용 가능한 모델 보고
node app/cli/main.mjs run "src/ 디렉터리를 읽고 이 프로젝트가 무엇을 하는지 요약해 줘"
node app/cli/main.mjs run "fizzbuzz.mjs를 작성하고 실행한 뒤, 출력의 앞 15개를 확인해 줘"
node app/cli/main.mjs chat                         # 대화형 세션
node app/cli/main.mjs resume <task-id>             # 중단된 작업을 재개
node app/cli/main.mjs log <session-id>             # 세션의 이벤트 로그 검사
```

### 설정

`config/feather.json`을 편집하세요. 여러 모델 엔드포인트를 정의하여 실행 중에 선택할 수 있습니다:

```jsonc
{
  "activeModel": "local",                // "models"에서 현재 활성화된 항목
  "models": [
    {
      "name": "local",
      "baseURL": "http://127.0.0.1:11434/v1", // 어떤 OpenAI 호환 엔드포인트
      "modelId": "qwen3-8b",       // 모델 서비스에서 보고하는 모델 이름
      "contextWindow": 32768,      // Harness가 목표하는 논리 컨텍스트 윈도우
      "maxOutputTokens": 4096,
      "timeoutMs": 120000
    }
  ],
  "maxSteps": 12,                     // 작업당 스텝 예산
  "language": "auto"                  // "zh" | "en" | "auto"
}
```

`Doctor`는 설정된 엔드포인트가 노출하는 모델을 나열하므로, 정확한 모델 이름을 복사할 수 있습니다. 모델 서비스는 사용자가 제공하는 외부 기능입니다: Feather는 모델 서비스 오프라인 상태에서도 시작되고 유지 가능(세션, 설정, 로그)합니다.

## 아키텍처

Feather는 제3자 의존성이 전혀 없는 단일 Node.js 22+ ESM 프로세스입니다.

```
cli/main.mjs                 진입점: run / resume / chat / sessions / log / doctor
  core/loop.mjs              Agent 루프: 컨텍스트 생성 → 모델 호출 → 도구 실행 → 계속
    core/context.mjs         컨텍스트 빌더(예산, 워킹셋, 중복 제거, 압축 폴백)
    core/budget.mjs          토큰 추정과 예산 계획
    core/state.mjs           작업 상태 머신
    models/gateway.mjs       스트리밍 모델 호출, 오류 분류, 제한된 재시도
    tools/registry.mjs       도구 실행, 타임아웃, 취소, 출력 예산
    tools/fs.mjs             파일 도구(목록 / 읽기 / 쓰기 / 수정 / 검색)
    tools/terminal.mjs       명령 실행(취소 가능, 프로세스 트리 종료)
    storage/session.mjs      세션 영속화(이벤트 로그 + 산출물)
  core/task.mjs              작업 위임(격리 컨텍스트의 하위 작업)
  runtime/paths.mjs          워크스페이스 경로 가드(fail-closed)
  runtime/policy.mjs         명령 권한 정책(deny-list, 실행 전 가드)
```

전체 모듈 계약 — 상태, 데이터 구조, 오류 의미론, 컨텍스트 계층 규칙 — 은 [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md)에 문서화되어 있습니다.

## 성능과 리소스

Feather는 더 큰 모델을 요구하기보다, 주어진 모델이 이미 가진 지능의 **실제 활용률**을 높이는 방향으로 설계되어 있습니다:

- **낭비되는 토큰 감소.** 중복 제거는 바이트 단위로 동일한 도구 출력을 압축하고, 워킹셋은 최근 작업을 유지하면서 더 오래되고 복구 가능한 세부 사항만 내보냅니다. 의미적 요약을 호출하는 시점은 결정론적 절감이 예산을 충족할 수 없을 때에만 한정됩니다.
- **프래픽스 안정성.** 시스템 프롬프트는 바이트 단위로 안정적이므로, 모델 백엔드가 요청 간에 KV 캐시 프래픽스를 재사용할 수 있습니다. 각 요청은 논리적 프래픽스 안정성 지시값(물리적 캐시 히트 지표가 아님)으로 프래픽스 해시를 기록합니다.
- **한정된 작업.** 작업당 스텝 예산과 무진전 검출기가 무진전 루프를 멈추게 하며, 그 루프가 예산 한계까지 돌아다니도록 방치하지 않습니다.

구체적인 환경별 수치는 사용 중인 모델과 하드웨어에 따라 달라지며, 이 프로젝트는 내부 감사 자료에 실측 베이스라인을 기록해 둡니다.

## 로드맵

- 지속적 컨텍스트 압박 하에서의 의미적 압축 튜닝.
- 데스크톱 UI(현재는 CLI만 존재).
- 장시간 지속 실행과 누수 탐지.
- 동일 조건에서의 비교 벤치마크.

## 기여

Issue와 Pull Request를 환영합니다. 코드베이스는 의도적으로 작게 유지되며, 코어를 경량하고 무의존으로 유지하는 기여가 우선됩니다. 모듈 경계와 변경 프로세스는 [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md)를 참고하세요.

## 라이선스

**Apache License 2.0. [LICENSE](LICENSE) 참고.**

내장된 Node.js 런타임은 MIT 라이선스를 사용하는 제3자 소프트웨어입니다. 릴리스 패키지의 `licenses/THIRD-PARTY-NOTICES.md`를 참고하세요.

---

<div align="center">

**생각을 가볍게, 더 멀리.**

</div>

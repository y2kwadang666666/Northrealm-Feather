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
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="다운로드" src="https://img.shields.io/badge/다운로드-v0.95.0%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>


[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

---

<div align="center">

## 이미 가진 GPU를 위해 만든, 가벼운 로컬 Agent 기반.

</div>


**북경령우는 개발자를 위한 순수 로컬 Agent 기반입니다**——깔끔하고, 빠르고, 안정적인
런타임이 이해·계획·기억·스케줄링·실행을 담당합니다. 내장 기능의 집적체가 아니라,
프로그래머가 통합 확장 인터페이스를 통해 자신의 도구로 확장하는 슬림한 기반입니다.
두 가지 대상 사용자:

- **가정 사용자 / 로컬 AI 애호가**: 설치해서 로컬 모델을 가리키면 끝. 모델 서비스 외
  설정 불필요.
- **프로그래머**: 안정적·고속·최소한의 로컬 개발 Agent 기반. 자신의 도구를 스스로
  작성하고, 스스로 연결하고, 스스로 확장——코어는 건드리지 않습니다.

**저정밀도 모델(Q4/Q5/Q8), 컨슈머 GPU(6–8 GB VRAM), 작은 KV 캐시(4K–8K 작업 컨텍스트)
에 종단간 최적화.** 데이터센터 불필요, 128K 윈도우 불필요, 벤더 종속 없음. 가정용
데스크톱의 9B 양자화 모델이 몇 초 안에 실제 엔지니어링 작업을 완료——몇 분 아닙니다.


## 스크린샷

| 새 대화 | 대화 |
|---|---|
| ![새 대화](docs/screenshots/en/01-new-chat.png) | ![대화](docs/screenshots/en/02-conversation.png) |

| 설정 | 모델 전환 |
|---|---|
| ![설정](docs/screenshots/en/03-settings.png) | ![모델 전환](docs/screenshots/en/04-model-menu.png) |
| Champion mode | Dual-Agent (Developer + Reviewer) |
|---|---|
| ![Champion mode](docs/screenshots/en/05-champion.png) | ![Dual-Agent](docs/screenshots/en/06-dual-agent.png) |

---

## Feather를 선택하는 이유

- **약 250밀리초에 시작.** 의존성 설치나 빌드가 필요 없이 폴더를 더블클릭하면 실행됩니다.
- **가정용 GPU에서 동작.** 6–8 GB VRAM, 양자화 모델, 작은 작업 컨텍스트를 위해 설계되었습니다.
- **설치 불필요.** 내장 Node.js 런타임과 순수 JavaScript만 사용하며 프레임워크나 데이터베이스가 없습니다. 문서 생성용 세 패키지(docx, exceljs, pptxgenjs)는 릴리스에 함께 포함됩니다.
- **세션을 넘어 이어지는 기억.** 날짜별 기록과 프로젝트 노트는 디스크에 저장되어 컨텍스트 크기에 영향을 받지 않습니다.
- **모든 모델과 호환.** OpenAI 호환 엔드포인트라면 로컬이든 클라우드든 사용 가능하며 공급자 종속이 없습니다.

- **모델 서비스를 보호합니다.** 영우는 모델 백엔드를 절대 중단해서는 안 되는 외부 기능으로 취급합니다. 각 백엔드의 프로필(Ollama / llama.cpp / vLLM / 클라우드 / 미확인)을 식별하고 요청 강도를 적응시킵니다; 모델 서비스의 시작·중지·재시작·kill·재설정을 거부합니다——이 결정권은 사용자에게 있습니다.
- **환경을 보호합니다.** 부하를 백엔드별로 조절: Ollama는 보수적, llama.cpp는 중등, vLLM은 고처리량, 미확인 백엔드는 보수적. 강등은 빠르고 승격은 느리며 관찰이 필요; 백엔드별 운영 경험을 작은 로컬 파일에 영속화하여 재시작 후 신중한 자세로 재개합니다.
- **프로젝트 목표에서 결코 이탈하지 않습니다.** 프로젝트 제약은 시스템 프롬프트(영구 보호 레이어, 절대 배제되지 않음)와 디스크에(대체된 요구사항은 무효화되고 삭제되지 않음) 있습니다. 10,000건의 역사 메시지 후에도 프로젝트 목표는 유지됩니다——제약은 아키텍처로 보호되며 모델 기억에 의존하지 않습니다.

**당신이 이미 가진 소비자용 GPU를 위해 설계되었습니다.** 북경령우는 데이터센터가 아니라
집에 있는 평범한 데스크톱을 대상으로 한 범용 **Agent Harness**입니다: **6–8 GB VRAM**,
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

## 메모리

Feather는 메모리를 디스크에 보관하고 현재 작업에 필요한 부분만 불러오므로, 메모리 용량이 모델의 컨텍스트 윈도우에 제약받지 않습니다. 장기 경험은 추가 전용 세션 이벤트 로그에서 날짜별로 보관되고, 프로젝트 연속성은 3단계 구조(프로젝트 개요, 모듈 색인, 모듈별 노트)로 관리됩니다. 실행마다 관련 프로젝트 메모리를 시스템 프롬프트에 불러오고 완료 시 결과를 다시 기록합니다. 모델은 `search_memory` 도구로 과거 세션과 프로젝트 노트를 필요할 때 검색할 수 있습니다.

일반적인 방식과의 차이:

- **벡터 DB, 임베딩, 추가 서비스가 필요 없습니다.** 메모리는 기존 이벤트 로그와 일반 Markdown 보관본일 뿐이며, 검색은 CPU에서 결정적으로 수행되고 서드파티 의존성이 없습니다.
- **고정 길이 요약 버퍼가 아닙니다.** 기록을 하나의 요약으로 압축하지 않고 날짜별 파일에 남겨 필요할 때 꺼내 쓰므로, 오래된 작업이 컨텍스트 예산을 차지하지 않습니다.
- **프로젝트 상태가 세션을 넘어 유지됩니다.** 프로젝트 규칙, 모듈 구성, 기록된 요구사항이 새 세션에서 다시 불러와져 매번 대화에서 재구성할 필요가 없습니다.
- **메모리는 데이터이며 명령이 아닙니다.** 불러온 메모리는 참고 자료로 제공되며 행동 지시로 취급되지 않습니다. 사용자의 명시적 지시가 항상 우선합니다.

## 성능과 리소스

일반 데스크톱과 소비용 GPU에서 실측했습니다. 지연 시간은 로컬 UI 엔드포인트이며, 실행 시간은 동일한 8K 작업을 두 가지 설정으로 비교한 결과입니다. 수치는 이 저장소 자체의 실행에서 나왔으며 재현 가능합니다.

### 로컬 UI 지연 시간 (p50 / p95, 밀리초)

```mermaid
xychart-beta
    title "Local GUI endpoint latency (ms)"
    x-axis ["page", "app.js", "style.css", "config", "list sessions", "create session"]
    y-axis "milliseconds" 0 --> 6
    bar [1.0, 1.4, 1.1, 0.6, 0.8, 3.0]
    line [2.0, 2.2, 1.9, 0.8, 0.9, 5.2]
```

### 접두사 안정성: 동일한 8K 작업, 두 가지 배치

```mermaid
xychart-beta
    title "Prefix reuse rate by list position"
    x-axis ["original position", "end of request"]
    y-axis "percent" 0 --> 100
    bar [44.1, 54.7]
```

제거 목록을 요청 끝으로 옮기자 접두사 재사용률이 44.1%에서 54.7%로 올랐고, 작업 시간은 27.2초에서 20.6초(−24%)로 줄었습니다. 16K에서는 동일 작업의 세션 내 재사용률이 81.9%에 도달했습니다.

### 작업 처리량

```mermaid
xychart-beta
    title "Tasks completed per run (9B, local)"
    x-axis ["8-task eval", "10-task stability", "30-task long session", "20-task resource audit"]
    y-axis "tasks" 0 --> 35
    bar [8, 10, 30, 20]
```

| 런 | 작업 수 | 총 시간 | 평균 / 작업 | p50 | p95 | 실패 |
|---|---|---|---|---|---|---|
| 능력 기준선 (6개 범주) | 12 | 88.5초 | 7.4초 | 6.6초 | 12.6초 | 0 |
| 안정성, 10개 작업 | 10 | 67.6초 | 6.8초 | — | — | 0 |
| 장시간 세션, 30개 작업 | 30 | 106.1초 | 3.5초 | — | — | 0 |
| 리소스 감사, 20개 작업 | 20 | — | — | — | — | 0 |
| 8개 작업 평가 (T01–T08) | 8 | 50.0초 | 6.2초 | 6.2초 | 14.3초 | 0 |

하나의 세션에서 30개 연속 작업이 **106초**(평균 3.5초) 만에 완료되며, **컨텍스트 오버플로 0, 무진전 정지 0, 실패 0**, 전체 런에서 RSS 증분 24.7 MiB입니다.

### 소형 모델 능력 (qwen3.5:4b, 4B)

| 시나리오 | 결과 |
|---|---|
| 세션 간 프로젝트 복구 | PASS |
| 모듈 간 작업 | PASS |
| 작업 중 요구사항 변경 | PASS |
| 단일 작업의 복잡한 긴 체인 (8단계) | PASS |
| 도구 실패 → 자체 복구 | PASS |
| 목표 달성: 불필요한 편집 없음 | PASS |

4B 양자화 모델이 외부 서비스 0으로 다단계 엔지니어링 작업—읽기, 편집, 실행, 검증—을 완료합니다.

### 기억 회상 (qwen3.5:4b)

| 시나리오 | 결과 |
|---|---|
| 세션 간 프로젝트 복구 (R01) | PASS |
| 모듈 간 컨텍스트 (R02) | PASS |
| 요구사항 변경 (R03) | PASS |

### 리소스_footprint

| 지표 | 값 |
|---|---|
| 20개 작업의 RSS 증가 | 3.2 MiB 총 (~160 KB / 작업) |
| 20개 작업의 Heap 증가 | 680 KB 총 (~34 KB / 작업) |
| GC 후 유휴 회복 | 12 KB RSS, 22 KB Heap |
| 30개 작업 세션의 RSS | 53.7 → 79.6 MiB (24.7 MiB 증분) |

### 멀티 백엔드 인수 (v0.5.0)

하네스는 네 개의 로컬 백엔드에 대해 수행되었으며, 각각 Feather 자체의 `chatStream` 경로를 통해(생 HTTP가 아님): 모델 발견, 프로필 감지, 실제 질문, 도구 호출, 스트리밍, 및 건강 확인. 네 개 모두 이상 0으로 통과했습니다.

| 백엔드 종류 | 모델 종류 | 감지된 프로필 | Q&A | 도구 호출 | 건강 |
|---|---|---|---|---|---|
| Ollama (단일 프로세스) | 9B, Q4 | ollama / 보수적 | 1624 ms | 1121 ms | 207 ms |
| vLLM (배치 서버) | 27B dense | vllm / 고처리량 | 317 ms | 527 ms | 22 ms |
| llama.cpp (MTP) | 27B dense, PQ2_0, 240K ctx, 추정 | llama-cpp / 중등 | 648 ms | 607 ms | 75 ms |
| Strata (MoE) | QWEN4 35B MoE, 256K ctx, 8070 전문가 | llama-cpp / 중등 | 1768 ms | 4559 ms | 11 ms |

Q&A는 짧은 사실 질문("숫자만 답해")이고, 도구 호출은 `get_weather` 요청이며, 건강은 모델 목록 왕복입니다. MoE 백엔드는 첫 번째 콜드 요청에서 가장 느리다(전문가가 VRAM으로 로드됨) 그러나 캐싱 후에는 111–127 tok/s에 도달합니다. vLLM은 가장 안정적입니다(3회 연속 요청에서 108 / 115 / 115 ms, ~7 ms 분산).

### 엔드투엔드 에이전트 지연 (MoE 백엔드, v0.5.0)

5개의 대표 작업, 각각 2회 실행(R1 = 콜드, R2 = 웜 캐시), 전체 AgentLoop(컨텍스트 빌드 → 모델 호출 → 도구 실행 → 검증)를 통해:

| 작업 | R1 총 | R2 총 | R2 TTFT | R2 tok/s | 결과 |
|---|---|---|---|---|---|
| 단순 질문 | 163 ms | 46 ms | 30 ms | 43.5 | PASS |
| 추론 | 851 ms | 57 ms | 34 ms | 35.1 | PASS |
| 코드 생성 | 1178 ms | 161 ms | 27 ms | 111.8 | PASS |
| 도구 호출 | 1711 ms | 241 ms | 25 ms | 112.0 | PASS |
| 긴 출력 (107 tok) | 2729 ms | 846 ms | 24 ms | 126.5 | PASS |

10 / 10 성공; 평균 총 798 ms, 평균 TTFT 338 ms, 종합 40.5 tok/s. 웜 캐시 TTFT는 35 ms 이하를 유지하므로, 하네스 오버헤드(스트리밍, 로드 제어, 도구 수렴)는 모델 시간에 비해 무시할 수 있습니다.

### 기억은 이탈하지 않는다 (v0.5.0)

프로젝트 목표는 퇴출 레이어가 절대 건드리지 않는 두 곳에 보관됩니다: 시스템 프롬프트(영구)와 디스크 상 프로젝트 저장소(대체된 요구사항은 삭제되지 않고 무효화됨). 컨텍스트 빌더 스트레스 테스트가 이 보장을 확인합니다:

| 히스토리 내 구 작업 메시지 수 | 빌드 시간 | 최종 요청 | 퇴출 | 프로젝트 목표 보존 |
|---|---|---|---|---|
| 500 | 40 ms | 484 tok | 63K tok | 예 |
| 1,000 | 59 ms | 485 tok | 127K tok | 예 |
| 5,000 | 182 ms | 505 tok | 675K tok | 예 |
| 10,000 | 354 ms | 507 tok | 1.36M tok | 예 |

10,000건의 역사 메시지 후에도, 발신 요청은 여전히 ~507 토큰이고 프로젝트 제약은 그대로입니다 — 메시지가 보호 레이어에 존재하지 메시지에 존재하지 않으므로, 모델에게 목표를 "기억하라"고 결코 요구하지 않습니다. 요구사항 변경은 디스크 상의 구 항목을 무효화하고(다음 읽기에서 다시 돌아오지 않으며), 모델의 반 제안은 기록된 사용자 요구사항으로 승격되지 않습니다. 31개의 결정론적 테스트가 이 경로들을 커버합니다; 388 / 388 통과.

Feather는 더 큰 모델을 요구하기보다, 주어진 모델이 이미 가진 지능의 **실제 활용률**을 높이는 방향으로 설계되어 있습니다:

- **낭비되는 토큰 감소.** 중복 제거는 바이트 단위로 동일한 도구 출력을 압축하고, 워킹셋은 최근 작업을 유지하면서 더 오래되고 복구 가능한 세부 사항만 내보냅니다. 의미적 요약을 호출하는 시점은 결정론적 절감이 예산을 충족할 수 없을 때에만 한정됩니다.
- **프래픽스 안정성.** 시스템 프롬프트는 바이트 단위로 안정적이므로, 모델 백엔드가 요청 간에 KV 캐시 프래픽스를 재사용할 수 있습니다. 각 요청은 논리적 프래픽스 안정성 지시값(물리적 캐시 히트 지표가 아님)으로 프래픽스 해시를 기록합니다.
- **한정된 작업.** 작업당 스텝 예산과 무진전 검출기가 무진전 루프를 멈추게 하며, 그 루프가 예산 한계까지 돌아다니도록 방치하지 않습니다.

구체적인 환경별 수치는 사용 중인 모델과 하드웨어에 따라 달라지며, 이 프로젝트는 내부 감사 자료에 실측 베이스라인을 기록해 둡니다.


### v0.9.0 - 4-Group Adaptive Benchmark (qwen38-27b-vllm, 12/15)

Four groups x three file tiers (S=2 files, M=6 files, L=15 files), each run through
the full AgentLoop with `--no-adaptive` (deterministic path, no subtask delegation):

| Group | Config | S (2 files) | M (6 files) | L (15 files) |
|---|---|---|---|---|
| A | layering off, attention off | 14054 tok, 2 req, PASS | 15727 tok, 2 req, PASS | 19619 tok, 2 req, PASS |
| B | layering on, attention off | 14630 tok, 2 req, PASS | 16303 tok, 2 req, PASS | 20110 tok, 2 req, PASS |
| C | layering off, attention on | 14054 tok, 2 req, PASS | 15727 tok, 2 req, PASS | 19619 tok, 2 req, PASS |
| D | all on | 14630 tok, 2 req, PASS x3 | 16303 tok, 2 req, PASS x3 | 20110 tok, 2 req, PASS x3 |

D vs A token overhead: **2-4%** (was 7-14% on 12/06 baseline). D group ran 3x per tier
for stability; all 18 runs passed with 0 failures, 0 subtasks, 0 compactions.
TTFT: 97-258 ms (warm), first request 468-1620 ms (cold).

### v0.9.0 - B-E Benchmark (qwen3.5:9b Ollama, 12/15)

Baseline (layering off) vs adaptive (layering auto), S (2 files) and L (8 files), 3 runs each:

| Run | Config | Tier | Avg Token | Avg Requests | Median Wall | Median Cached | Success |
|---|---|---|---|---|---|---|---|
| AS | baseline | S (2) | 28792 | 3 | 6041 ms | 25980 | 3/3 |
| AL | baseline | L (8) | 242435 | 9 | 21288 ms | 226116 | 3/3 |
| ES | adaptive | S (2) | 29935 | 3 | 5904 ms | 27126 | 3/3 |
| EL | adaptive | L (8) | 251019 | 9 | 21399 ms | 234711 | 3/3 |

Adaptive mode adds **~4% tokens** (ES vs AS: 29935 vs 28792; EL vs AL: 251019 vs 242435)
for the layering overhead. Wall time is within 2% between baseline and adaptive.
TTFT after cold start: 112-215 ms (S), 118-276 ms (L). Cached tokens: 85-93% of prompt.
All 12 runs passed, 0 failures, 0 compactions, 0 subtasks.

## 확장 API (v0.8.0)

v0.8.0은 **범용 도구 확장 인터페이스**를 정의합니다. 프로그래머는 커스텀 도구를 독립 ES Module 파일로 등록할 수 있으며 — 코어 수정, 재빌드, 플러그인 프레임워크가 필요 없습니다.

### 모듈 계약

각 확장 기능은 확장 디렉터리(기본 `~/.feather/data/extensions/`, `FEATHER_EXTENSIONS_DIR`로 재정의 가능)에 배치되는 `.mjs` 파일입니다:

```javascript
export default {
  name: 'my_tool',           // 고유 식별자 (snake_case)
  description: 'What it does.',  // 모델이 언제 호출할지 결정하기 위해 이것을 읽음
  parameters: {              // JSON Schema 부분 집합
    type: 'object',
    properties: {
      input: { type: 'string', description: 'Input' },
    },
    required: ['input'],
  },
  sideEffect: false,        // true = 외부 상태를 수정할 수 있음
  timeoutMs: 30000,         // 실행 시간 초과 (기본 30 초)

  async handler(args, ctx) {
    // args: 모델로부터 검증된 파라미터
    // ctx:  { workspace: { resolve(path), root }, signal, dataDir }
    return { content: 'result text sent back to the model' };
  },
};
```

### Feather가 제공하는 것

| 관심사 | 담당 |
|---|---|
| 발견 | 시작 시 `.mjs` 파일 스캔 (정렬, 결정론적) |
| 등록 | `registry.register()` — 내장 도구와 동일한 경로 |
| 파라미터 검증 | JSON Schema 부분 집합 (type / required / enum) |
| 실행 | 통합 실행기: 시간 초과 / 취소 / 출력 예산 |
| 결과 전달 | 구조화 결과 → 도구 메시지 → 다음 단계에서 모델이 보임 |
| 오류 격리 | 손상된 1개 모듈이 다른 모듈이나 시작을 블록하지 않음 |
| 이름 충돌 | 내장 도구는 절대 오버라이드되지 않음 (Fail-Closed) |

### Feather가 **제공하지 않는** 것

- 플러그인 마켓플레이스, 의존성 관리자, 버전 리졸버
- 멀티유저 권한 또는 엔터프라이즈 접근 제어
- 핫리로드 또는 백그라운드 워처
- OS 수준 샌드박스 (확장 기능은 프로세스 자체의 특권으로 실행 — 작성했거나 의도적으로 설치한 신뢰 코드) |

### 개발자 워크플로

```bash
# 1. 도구를 확장 디렉터리에 배치
cp my-tool.mjs ~/.feather/data/extensions/

# 2. Feather 재시작 — 도구가 자동으로 등록됨
#    stderr: [ext] my-tool.mjs: tool "my_tool" registered

# 3. 모델은 이제 그것을 보고 호출할 수 있음
$ feather run "Use my_tool to process report.csv"
```

전체 참조: [docs/EXTENSION_DEVELOPMENT.md](docs/EXTENSION_DEVELOPMENT.md).
동작 예시: [examples/extensions/file-info.mjs](examples/extensions/file-info.mjs).


## 로드맵
- **v0.95.0** — 엔지니어링 워크플로 릴리스. 코드 인텔리전스를 추가: 심볼 검색, 정의 및 참조 조회, 크로스파일 의존성 분석, 정적 호출 그래프 영향 분석. 정밀 편집을 추가: 텍스트 정확 매칭, 다중 발생 편집, 체크포인트 복구 지원 다중 파일 일괄 편집. 작업 단위 파일 스냅샷을 추가: 변경 검토와 단일 파일/작업 단위 되돌리기(GUI 및 CLI 모두). 워크스페이스 루트 및 하위 디렉터리의 프로젝트 AGENTS.md 탐지를 추가(각 규정이 적용되는 파일 범위로 스코프). 브라우저 렌더링과 스크린샷 캡처를 개선하고 기본 멀티모달 도구 피드백을 추가. 대화 기록 사이드바 제목이 과대했던 문제를 수정(사이드바 제목은 12.5px으로, 채팅 헤더 제목은 15.5px 유지). 대화를 다시 열거나 새로고침할 때 도구 호출 접힘 그룹과 세그먼트화 된 협업 보고서를 복원하며, 성공/실패 건수는 구조화 도구 결과에서 산출. 자동화 테스트 1223개 통과.
- **v0.9.0** — Major release: dual-Agent collaboration (Developer + Reviewer), AI Champion competition with arbitration, free model role assignment, full GUI internationalization (10 languages), model configuration center, file preview (SVG/HTML/PNG/TXT/JSON with source toggle), adaptive load control, dynamic execution budget, project memory, 1004 automated tests.

- **v0.8.2** — 네이티브 문서 작성 기반 정식 릴리스: Word(생성/이미지/표/섹션), Excel(생성/여러 시트/수식/조건부 서식/**진짜 편집 가능한 네이티브 차트**——막대/선/파이), PowerPoint(생성/레이아웃/이미지/기초 시각 디자인), Markdown, HTML, 다중 소스 문서 종합, 기존 Word 문서 수정, 문서 읽기 및 첨부 처리, GUI/CLI/서브태스크 통합 도구 진입점. 667/669 자동 테스트, 실 Microsoft Excel 16 검증 완료(5/5 시나리오, 수리 대화상자 없음).
- **v0.8.0** — 문서 생성 강화: Markdown→Word/Excel/PPT의 H1 제목 보존, Excel 네이티브 차트의 정확한 시트명 참조, 다중 소스 병합(소스별 H1 보존), Word 문서 수정(modify_word_doc), 77/77 테스트, MS Office COM 검증 완료.
- **v0.7.0** — 데이터 보호 강화: 휴지통 신뢰성(EXDEV 내결함성 + 복원 검증 + 메타데이터 보호 + 18개 고장 주입 테스트), Git 프록시 연결성 검증.
- **v0.6.2** — 프로젝트 휴지통, Git 프록시, 삭제 명령 인터셉트 + Git 보호.
- **v0.6.1** — Git 네이티브 개발, `http_get` 도구, 프록시 지원(HTTP/HTTPS/SOCKS5).
- **v0.6.0** — 확장 API: 일반 도구 인터페이스, 개발자 문서, 참조 예시.
- Office 문서 편집을 첫 커뮤니티 확장 사례로 (코어에 포함하지 않음).
- 지속적인 컨텍스트 압력 하에서 의미론적 압축 튜닝.
- 더 풍부한 GUI: 첨부파일, 드래그 앤 드롭 이미지, 모델별 추론 옵션.
- 동일 모델·동일 하드웨어 조건에서 다른 Agent 하네스와의 비교 벤치마크.
- 멀티 GPU 및 CPU 전용 백엔드.


## 기여

Issue와 Pull Request를 환영합니다. 코드베이스는 의도적으로 작게 유지되며, 코어를 경량하고 무의존으로 유지하는 기여가 우선됩니다. 모듈 경계와 변경 프로세스는 [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md)를 참고하세요.

## 라이선스

**Apache License 2.0. [LICENSE](LICENSE) 참고.**

내장된 Node.js 런타임은 MIT 라이선스를 사용하는 제3자 소프트웨어입니다. 릴리스 패키지의 `licenses/THIRD-PARTY-NOTICES.md`를 참고하세요.

---

<div align="center">

**생각을 가볍게, 더 멀리.**

</div>

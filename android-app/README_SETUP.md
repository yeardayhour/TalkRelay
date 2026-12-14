# TalkRelay Android (단독 실행형 카카오톡 AI 비서)

웹 서버를 따로 켜지 않아도 안드로이드 휴대폰 자체에서 카카오톡 알림을 감지(`NotificationListenerService`)하고, Gemini(`gemini-4-hydrogen`)로 답장을 생성해 인라인 답장(`RemoteInput`)으로 회신하는 완전한 Android Studio 프로젝트입니다.

## 1. Android Studio에서 프로젝트 열기
1. [Android Studio](https://developer.android.com/studio)를 설치합니다.
2. 다운로드한 ZIP 압축을 푼 뒤, Android Studio에서 **Open**을 눌러 이 폴더(`TalkRelayAndroid`)를 선택합니다.
3. `local.properties.example`을 참고해 프로젝트 루트의 `local.properties` 파일에 아래 한 줄을 추가합니다. (Android Studio가 `sdk.dir=...`을 자동으로 만든 파일 맨 아래에 추가하세요.)
   ```properties
   GEMINI_API_KEY=여기에_본인의_GEMINI_API_KEY
   ```
   *(선택 사항: 웹 대시보드 서버 연동 모드를 함께 쓰려면 `TALKRELAY_SERVER_URL`과 `TALKRELAY_BRIDGE_TOKEN`도 추가할 수 있습니다.)*

## 2. 스마트폰에 설치 및 권한 허용
1. 스마트폰의 **개발자 옵션 > USB 디버깅**을 켠 뒤 PC와 연결하고 상단 **Run (▶)** 버튼을 누릅니다.
2. 앱이 실행되면 **권한 및 설정 > 알림 접근 권한 설정 열기**를 누릅니다.
3. **Android 13 / 14 이상에서 스위치가 회색으로 잠겨 있는 경우**:
   - 휴대폰 **설정 > 앱 > TalkRelay 카톡 AI > 우측 상단 ⋮ (더보기) > 제한된 설정 허용**을 먼저 누른 뒤 다시 알림 접근 권한을 켜주세요.
4. 카카오톡 앱 설정에서 **알림 켜기 + 알림 표시 내용(이름 + 메시지)**이 켜져 있어야 본문을 읽을 수 있습니다.

## 3. 주요 기능
- **대화방별 모드**: `자동`(즉시 RemoteInput 답장), `승인`(상단 알림에 '초안 전송'/'무시' 버튼 및 앱 내 수정 전송), `꺼짐`
- **페르소나 & 최근 문맥 기억**: 안드로이드 내부 SQLite(`LocalStore.kt`)에 대화방별 말투와 최근 N건의 대화를 저장합니다.

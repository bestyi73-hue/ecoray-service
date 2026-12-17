# ECORAY Service 로그인/권한 설정 가이드

첫 화면 로그인, 어드민/일반 사용자 권한, 자료 사용 신청·승인 기능을
Supabase(Auth + Postgres + private Storage)로 운영하는 방법입니다.

## 권한 구조

| 구분 | 트러블슈팅 매뉴얼 | 매뉴얼/서비스 문서/소프트웨어 | 계정·신청 관리 |
|---|---|---|---|
| 어드민 | 접근 가능 | 모두 접근 가능 | 가능 |
| 일반 사용자 | 접근 가능 | 접근 불가 | 불가 |
| 승인된 일반 사용자 | 접근 가능 | **승인된 자료만** 접근 가능 | 불가 |

- 아이디/비밀번호는 회사에서 발급합니다. 회원가입 기능은 없습니다.
- 일반 사용자는 자료실 메뉴가 보이지 않고, 자료 목록에는 트러블슈팅과
  승인된 자료만 표시됩니다.
- 자료가 필요한 일반 사용자는 사이트에서 자료명과 사유를 적어 신청하고,
  어드민이 승인하면 그 자료만 목록에 나타나고 다운로드할 수 있습니다.
- 어드민은 승인한 권한을 언제든 회수할 수 있습니다.

## 1. Supabase 프로젝트 만들기

1. https://supabase.com 에서 회사 계정으로 프로젝트를 생성합니다.
2. 프로젝트가 준비되면 **Settings → API**에서 아래 두 값을 확인합니다.
   - Project URL
   - anon public key
3. `service_role` 키는 서버 전용 비밀 키입니다. **절대 웹사이트 코드나
   GitHub에 넣지 마세요.** anon key는 공개되어도 되며, 실제 접근 제어는
   데이터베이스 RLS 정책이 담당합니다.

## 2. 데이터베이스 스키마 적용

1. Supabase 대시보드 **SQL Editor**를 엽니다.
2. 이 저장소의 `supabase/schema.sql` 전체를 붙여 넣고 실행합니다.
3. 이 스크립트가 만드는 것:
   - `profiles` (역할: admin/user, 활성 여부)
   - `materials` (자료 목록)
   - `access_requests` (자료 사용 신청/승인 상태)
   - RLS 정책 (어드민 전체, 일반 사용자는 트러블슈팅 + 승인 자료만)
   - 비공개 Storage 버킷 `materials`와 그 접근 정책

## 3. 회원가입 끄기

계정은 회사에서만 발급하므로 공개 회원가입을 막습니다.

1. **Authentication → Sign In / Providers** 페이지의
   **User Signups** 섹션에서 "Allow new users to sign up"을 끕니다.
   (Email 제공자 설정 창 안에는 이 항목이 없습니다.)
2. 같은 **User Signups** 섹션에서 "Confirm email"도 끕니다.
   계정은 어드민이 직접 발급하므로 이메일 인증이 필요 없습니다.
   계정 생성 시에는 "Auto Confirm User"도 체크합니다.
3. **Email** 제공자 설정에서는 "Enable email provider"는 켜 둔 채로,
   "Enable magic links and email OTP"만 끕니다.

## 4. 어드민 계정 만들기

1. **Authentication → Users → Add user**에서 어드민 이메일과 비밀번호를
   입력해 계정을 만듭니다. (프로필이 자동 생성됩니다.)
2. **SQL Editor**에서 아래를 실행해 어드민 권한을 부여합니다.
   이메일은 실제 어드민 계정으로 바꾸세요.

   ```sql
   update public.profiles set role = 'admin'
   where email = 'admin@example.com';
   ```

## 5. 일반 사용자 계정 발급

1. **Authentication → Users → Add user**에서 사용자 이메일과 임시
   비밀번호를 입력합니다.
2. 발급한 아이디/비밀번호를 사용자에게 전달합니다.
3. 사용자를 막으려면 사이트의 어드민 화면에서 "활성" 체크를 해제하거나,
   Supabase 대시보드에서 계정을 삭제/차단합니다.

## 6. 자료 등록

방법 A — 사이트 어드민 화면 사용 (권장)

1. 어드민 계정으로 로그인합니다.
2. 우하단 **어드민 승인** 버튼 → **자료 등록**에서 자료명, 종류, 리비전,
   파일을 입력해 업로드합니다.
3. 파일은 비공개 버킷에 저장되고, 권한이 있는 사용자만 서명된
   다운로드 링크(120초 유효)로 받을 수 있습니다.

방법 B — 대시보드에서 직접 등록

1. **Storage → materials** 버킷에 파일을 업로드합니다.
   예: `manual/HF525_Plus_User_Manual.pdf`
2. **SQL Editor**에서 자료 정보를 등록합니다.

   ```sql
   insert into public.materials (title, category, revision, storage_path, file_name)
   values ('HF525 Plus User Manual', 'manual', 'Rev. 1.0',
           'manual/HF525_Plus_User_Manual.pdf', 'HF525_Plus_User_Manual.pdf');
   ```

자료 종류(`category`) 값: `manual`(매뉴얼), `service`(서비스 문서),
`software`(소프트웨어), `troubleshooting`(트러블슈팅).

> 대용량 소프트웨어 파일은 Supabase 요금제의 파일 크기/용량 제한을
> 확인하세요. 제한을 넘으면 별도 파일 저장소와 연동이 필요합니다.

## 7. 웹사이트에 설정값 입력

1. `auth-config.js`를 열어 Project URL과 anon key를 입력합니다.

   ```js
   window.ECORAY_SUPABASE_CONFIG = {
     url: "https://프로젝트ID.supabase.co",
     anonKey: "anon public key",
     storageBucket: "materials"
   };
   ```

2. 설정값이 placeholder인 동안은 로그인 화면에 "로그인 설정이
   필요합니다" 안내가 뜨고 사이트 내용이 가려집니다.

## 8. index.html에 로그인 레이어 연결

`index.html`의 `</body>` 바로 앞에 아래 세 줄을 추가합니다.
(기존 카테고리/문의/트러블슈팅 흐름은 그대로 유지됩니다.)

```html
<link rel="stylesheet" href="auth.css">
<script src="auth-config.js"></script>
<script src="auth.js"></script>
```

## 9. 동작 확인 체크리스트

- [ ] 로그인 전에는 첫 화면에 로그인 창만 보이고 사이트 내용이 가려진다.
- [ ] 어드민 로그인 시 자료실 메뉴와 모든 자료가 보이고,
      우하단에 "어드민 승인" 버튼이 나타난다.
- [ ] 일반 사용자 로그인 시 자료실 메뉴가 숨겨지고, 자료 목록에는
      트러블슈팅 매뉴얼만 보인다.
- [ ] 일반 사용자가 자료 사용을 신청하면 어드민 화면에 신청이 뜬다.
- [ ] 어드민이 자료를 선택해 승인하면, 그 사용자의 자료 목록에
      해당 자료만 추가되고 다운로드된다.
- [ ] 어드민이 거절/회수하면 해당 자료에 다시 접근할 수 없다.
- [ ] 승인되지 않은 자료의 다운로드 링크를 직접 알아도 받을 수 없다.
      (파일은 비공개 버킷에 있고 서명 URL로만 발급됩니다.)

## 주의사항

- 화면에서 메뉴를 숨기는 것은 편의 기능일 뿐입니다. 실제 보안은
  RLS 정책과 비공개 Storage가 담당하므로, 자료 파일은 반드시
  `materials` 버킷에만 올리고 GitHub 저장소에는 올리지 마세요.
- 가격표 등 민감한 자료는 승인 대상 자료로 등록하기 전에
  공개 범위를 다시 확인하세요.
- 비밀번호를 잊어버린 사용자는 어드민이 Supabase 대시보드에서
  비밀번호를 재설정해 다시 전달합니다.

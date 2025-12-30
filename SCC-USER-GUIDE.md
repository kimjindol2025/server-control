# 🎮 Server Control Center 사용 가이드

**인간을 위한 간단 명령어 모음**

---

## 📍 서버 접속

```bash
# SSH 접속
ssh 73          # DNS 서버
ssh 232         # 시뮬 서버  
ssh 253         # 메인 서버
ssh company     # 회사 서버

# 외부 접속 (회사→집)
ssh 73-ext
ssh 232-ext
ssh 253-ext
```

---

## 🔍 서버 상태 확인

### 1. 전체 서버 상태 (한눈에)
```bash
# 253 서버에서 실행
ssh 253
curl -H "x-api-key: scc-2024-key" http://localhost:50450/api/status | jq
```

### 2. 특정 서버만 확인
```bash
# 253 서버 상태
curl -H "x-api-key: scc-2024-key" http://localhost:50450/api/status/253 | jq

# 73 서버 상태  
curl -H "x-api-key: scc-2024-key" http://localhost:50450/api/status/73 | jq

# 232 서버 상태
curl -H "x-api-key: scc-2024-key" http://localhost:50450/api/status/232 | jq
```

---

## 🚀 PM2 앱 관리

### 1. 전체 앱 목록 보기
```bash
ssh 253
curl -H "x-api-key: scc-2024-key" http://localhost:50450/api/apps | jq
```

### 2. 앱 재시작
```bash
# 253 서버의 dns-manager 재시작
curl -X PUT -H "x-api-key: scc-2024-key" \
  http://localhost:50450/api/apps/253/dns-manager/restart

# 73 서버의 ssh-hub 재시작
curl -X PUT -H "x-api-key: scc-2024-key" \
  http://localhost:50450/api/apps/73/ssh-hub/restart

# 232 서버의 citizen-api 재시작
curl -X PUT -H "x-api-key: scc-2024-key" \
  http://localhost:50450/api/apps/232/citizen-api/restart
```

### 3. 앱 정지
```bash
# 253 서버의 dns-manager 정지
curl -X PUT -H "x-api-key: scc-2024-key" \
  http://localhost:50450/api/apps/253/dns-manager/stop
```

### 4. 서버 전체 앱 재시작 (위험!)
```bash
# 253 서버 모든 앱 재시작
curl -X PUT -H "x-api-key: scc-2024-key" \
  http://localhost:50450/api/restart-all/253

# 73 서버 모든 앱 재시작  
curl -X PUT -H "x-api-key: scc-2024-key" \
  http://localhost:50450/api/restart-all/73

# 232 서버 모든 앱 재시작
curl -X PUT -H "x-api-key: scc-2024-key" \
  http://localhost:50450/api/restart-all/232
```

---

## 💻 원격 명령 실행

### SSH로 명령 보내기
```bash
# 73 서버에서 ls 실행
curl -X POST -H "x-api-key: scc-2024-key" \
  -H "Content-Type: application/json" \
  -d '{"command": "ls -la /home/kim"}' \
  http://localhost:50450/api/exec/73

# 232 서버에서 디스크 확인
curl -X POST -H "x-api-key: scc-2024-key" \
  -H "Content-Type: application/json" \
  -d '{"command": "df -h"}' \
  http://localhost:50450/api/exec/232

# 253 서버에서 메모리 확인
curl -X POST -H "x-api-key: scc-2024-key" \
  -H "Content-Type: application/json" \
  -d '{"command": "free -h"}' \
  http://localhost:50450/api/exec/253
```

---

## 🏥 헬스체크

### SCC 자체가 살아있는지 확인
```bash
# 253 서버에서
curl http://localhost:50450/health
# 결과: {"status":"ok","timestamp":"2025-12-30T..."}
```

---

## 🎯 자주 쓰는 패턴

### 패턴 1: "모든 서버 상태 확인"
```bash
ssh 253 "curl -s -H 'x-api-key: scc-2024-key' http://localhost:50450/api/status | jq"
```

### 패턴 2: "특정 앱 재시작"
```bash
# 로컬에서 (253 서버 기준)
ssh 253 "curl -X PUT -H 'x-api-key: scc-2024-key' http://localhost:50450/api/apps/253/dns-manager/restart"
```

### 패턴 3: "원격 서버에서 명령 실행"
```bash
ssh 253 "curl -X POST -H 'x-api-key: scc-2024-key' -H 'Content-Type: application/json' -d '{\"command\": \"pm2 list\"}' http://localhost:50450/api/exec/73"
```

---

## 📊 현재 서버 구성 (5대)

| 서버 | 역할 | SSH 단축키 | 주요 앱 |
|------|------|------------|---------|
| **73** | DNS/게이트웨이 | `ssh 73` | dns-manager, ssh-hub |
| **253** | 메인/허브 | `ssh 253` | kimdb, pm2-api, server-control |
| **232** | DB/시뮬 | `ssh 232` | citizen-api, million-ai |
| **회사** | 개발/CI-CD | `ssh company` | - |
| **로컬** | 작업 PC | - | - |

---

## 🔐 인증

**모든 API 호출에 필수:**
```bash
-H "x-api-key: scc-2024-key"
```

---

## 💡 팁

### 별칭 만들기 (~/.bashrc 또는 ~/.zshrc)
```bash
# 전체 서버 상태
alias scc-status='ssh 253 "curl -s -H \"x-api-key: scc-2024-key\" http://localhost:50450/api/status | jq"'

# 전체 앱 목록
alias scc-apps='ssh 253 "curl -s -H \"x-api-key: scc-2024-key\" http://localhost:50450/api/apps | jq"'

# dns-manager 재시작
alias restart-dns='ssh 253 "curl -X PUT -H \"x-api-key: scc-2024-key\" http://localhost:50450/api/apps/253/dns-manager/restart"'

# ssh-hub 재시작  
alias restart-ssh='ssh 253 "curl -X PUT -H \"x-api-key: scc-2024-key\" http://localhost:50450/api/apps/73/ssh-hub/restart"'
```

사용:
```bash
scc-status        # 전체 서버 상태
scc-apps          # 전체 앱 목록
restart-dns       # DNS Manager 재시작
restart-ssh       # SSH Hub 재시작
```

---

## ⚠️ 주의사항

1. **인증키 필수**: 모든 API 호출에 `x-api-key: scc-2024-key` 헤더 필요
2. **253 서버에서만**: SCC는 253 서버 포트 50450에서만 실행됨
3. **restart-all 조심**: 서버 전체 앱 재시작은 신중하게 사용
4. **외부 접속 불가**: SCC는 localhost만 허용 (보안)

---

## 🆘 문제 해결

### "Unauthorized" 에러
```bash
# x-api-key 헤더 추가 확인
curl -H "x-api-key: scc-2024-key" http://localhost:50450/health
```

### "Connection refused"
```bash
# SCC가 실행 중인지 확인
ssh 253 "pm2 list | grep server-control"

# 재시작
ssh 253 "pm2 restart server-control"
```

### "Cannot find server"
```bash
# 서버 이름 확인 (253, 73, 232만 가능)
curl -H "x-api-key: scc-2024-key" http://localhost:50450/api/status
```

---

**제작**: KimNexus Infrastructure Team  
**버전**: 1.0  
**날짜**: 2025-12-30

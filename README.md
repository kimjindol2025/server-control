# KPM (Kim Process Manager) v1.0

> 초경량 프로세스 매니저 - PM2 대체 (15KB)

## 특징

| 항목 | KPM | PM2 |
|------|-----|-----|
| 크기 | **15KB** | 50MB |
| 언어 | Bash | Node.js |
| 의존성 | 없음 | Node.js |
| 메모리 | ~1MB | ~50MB |
| 자동 재시작 | ✅ | ✅ |
| HTTP API | ✅ | ✅ |
| 클러스터 | ❌ | ✅ |

## 설치

```bash
# 다운로드
curl -O https://gogs.ai-empire.kr/kim/server-control/raw/master/kpm.sh
chmod +x kpm.sh

# 시스템 설치 (선택)
sudo mv kpm.sh /usr/local/bin/kpm
```

## 사용법

### 기본 명령어

```bash
# 프로세스 시작
kpm start myapp "node server.js"

# 프로세스 목록
kpm list

# 프로세스 중지
kpm stop myapp

# 프로세스 재시작
kpm restart myapp

# 로그 보기
kpm logs myapp

# 전체 중지
kpm stop-all
```

### HTTP API 서버

```bash
# API 서버 시작 (포트 50501)
kpm api-start

# API 서버 중지
kpm api-stop
```

### API 엔드포인트

| 메소드 | 경로 | 설명 |
|--------|------|------|
| GET | `/api/list` | 프로세스 목록 |
| POST | `/api/start` | 프로세스 시작 |
| POST | `/api/stop` | 프로세스 중지 |
| POST | `/api/restart` | 프로세스 재시작 |
| GET | `/api/logs/:name` | 로그 조회 |

### API 사용 예제

```bash
# 프로세스 목록
curl http://localhost:50501/api/list

# 프로세스 시작
curl -X POST http://localhost:50501/api/start \
  -d name:myapp

# 프로세스 중지
curl -X POST http://localhost:50501/api/stop \
  -d {name:myapp}
```

## 프로세스 설정

### 환경변수

```bash
# 작업 디렉토리
KPM_DIR=~/.kpm

# API 포트
KPM_API_PORT=50501

# 로그 보관 일수
KPM_LOG_DAYS=7
```

### 디렉토리 구조

```
~/.kpm/
├── pids/          # PID 파일
│   └── myapp.pid
├── logs/          # 로그 파일
│   ├── myapp.log
│   └── myapp.err
└── config/        # 설정 파일
    └── myapp.conf
```

## 자동 재시작

KPM은 프로세스 종료 시 자동으로 재시작합니다:

```bash
# 자동 재시작 활성화 (기본)
kpm start myapp "node server.js" --restart

# 자동 재시작 비활성화
kpm start myapp "node server.js" --no-restart

# 재시작 딜레이 설정 (초)
kpm start myapp "node server.js" --restart-delay 5
```

## 시스템 서비스

### systemd 등록

```bash
# 서비스 파일 생성
sudo tee /etc/systemd/system/kpm.service << SERVICE
[Unit]
Description=KPM Process Manager
After=network.target

[Service]
Type=simple
ExecStart=/usr/local/bin/kpm api-start
ExecStop=/usr/local/bin/kpm api-stop
Restart=always
User=kimjin

[Install]
WantedBy=multi-user.target
SERVICE

# 서비스 시작
sudo systemctl enable kpm
sudo systemctl start kpm
```

## Kim Stack

KPM은 Kim Stack의 일부입니다:

| 컴포넌트 | 크기 | 대체 |
|----------|------|------|
| kim-nginx | 122KB | Nginx (1.3MB) |
| kim-node | 1.3MB | Node.js (90MB) |
| **KPM** | **15KB** | PM2 (50MB) |
| **합계** | **1.4MB** | **141MB** |

**107배 경량화** 달성!

## 라이선스

MIT License

## 저자

Kim Stack Project
EOF cat > ~/server-control/README.md << "EOF"
# KPM (Kim Process Manager) v1.0

> 초경량 프로세스 매니저 - PM2 대체 (15KB)

## 특징

| 항목 | KPM | PM2 |
|------|-----|-----|
| 크기 | **15KB** | 50MB |
| 언어 | Bash | Node.js |
| 의존성 | 없음 | Node.js |
| 메모리 | ~1MB | ~50MB |
| 자동 재시작 | ✅ | ✅ |
| HTTP API | ✅ | ✅ |
| 클러스터 | ❌ | ✅ |

## 설치

```bash
# 다운로드
curl -O https://gogs.ai-empire.kr/kim/server-control/raw/master/kpm.sh
chmod +x kpm.sh

# 시스템 설치 (선택)
sudo mv kpm.sh /usr/local/bin/kpm
```

## 사용법

### 기본 명령어

```bash
# 프로세스 시작
kpm start myapp "node server.js"

# 프로세스 목록
kpm list

# 프로세스 중지
kpm stop myapp

# 프로세스 재시작
kpm restart myapp

# 로그 보기
kpm logs myapp

# 전체 중지
kpm stop-all
```

### HTTP API 서버

```bash
# API 서버 시작 (포트 50501)
kpm api-start

# API 서버 중지
kpm api-stop
```

### API 엔드포인트

| 메소드 | 경로 | 설명 |
|--------|------|------|
| GET | `/api/list` | 프로세스 목록 |
| POST | `/api/start` | 프로세스 시작 |
| POST | `/api/stop` | 프로세스 중지 |
| POST | `/api/restart` | 프로세스 재시작 |
| GET | `/api/logs/:name` | 로그 조회 |

### API 사용 예제

```bash
# 프로세스 목록
curl http://localhost:50501/api/list

# 프로세스 시작
curl -X POST http://localhost:50501/api/start \
  -d command:node server.js

# 프로세스 중지
curl -X POST http://localhost:50501/api/stop \
  -d {name:myapp}
```

## 프로세스 설정

### 환경변수

```bash
# 작업 디렉토리
KPM_DIR=~/.kpm

# API 포트
KPM_API_PORT=50501

# 로그 보관 일수
KPM_LOG_DAYS=7
```

### 디렉토리 구조

```
~/.kpm/
├── pids/          # PID 파일
│   └── myapp.pid
├── logs/          # 로그 파일
│   ├── myapp.log
│   └── myapp.err
└── config/        # 설정 파일
    └── myapp.conf
```

## 자동 재시작

KPM은 프로세스 종료 시 자동으로 재시작합니다:

```bash
# 자동 재시작 활성화 (기본)
kpm start myapp "node server.js" --restart

# 자동 재시작 비활성화
kpm start myapp "node server.js" --no-restart

# 재시작 딜레이 설정 (초)
kpm start myapp "node server.js" --restart-delay 5
```

## 시스템 서비스

### systemd 등록

```bash
# 서비스 파일 생성
sudo tee /etc/systemd/system/kpm.service << SERVICE
[Unit]
Description=KPM Process Manager
After=network.target

[Service]
Type=simple
ExecStart=/usr/local/bin/kpm api-start
ExecStop=/usr/local/bin/kpm api-stop
Restart=always
User=kimjin

[Install]
WantedBy=multi-user.target
SERVICE

# 서비스 시작
sudo systemctl enable kpm
sudo systemctl start kpm
```

## Kim Stack

KPM은 Kim Stack의 일부입니다:

| 컴포넌트 | 크기 | 대체 |
|----------|------|------|
| kim-nginx | 122KB | Nginx (1.3MB) |
| kim-node | 1.3MB | Node.js (90MB) |
| **KPM** | **15KB** | PM2 (50MB) |
| **합계** | **1.4MB** | **141MB** |

**107배 경량화** 달성!

## 라이선스

MIT License

## 저자

Kim Stack Project

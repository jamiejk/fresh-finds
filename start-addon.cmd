@echo off
cd /d "%~dp0"

if not defined TMDB_API_KEY (
  if exist .env (
    for /f "usebackq eol=# tokens=1,* delims==" %%A in (".env") do (
      if /i "%%A"=="TMDB_API_KEY" set "TMDB_API_KEY=%%B"
      if /i "%%A"=="OMDB_API_KEY" set "OMDB_API_KEY=%%B"
      if /i "%%A"=="PORT" set "PORT=%%B"
      if /i "%%A"=="RT_API_BASE_URL" set "RT_API_BASE_URL=%%B"
      if /i "%%A"=="RT_API_KEY" set "RT_API_KEY=%%B"
    )
  )
)

if "%TMDB_API_KEY%"=="" (
  echo TMDB_API_KEY is not set. Add it to .env then re-run.
  exit /b 1
)

if "%PORT%"=="" set PORT=7000
set USE_HTTPS=false

echo Starting Fresh Finds on port %PORT% ...
node src\index.js

FROM python:3.12-slim
WORKDIR /app
COPY backend/requirements*.txt backend/
RUN pip install --no-cache-dir -r backend/requirements-google.txt
COPY backend/ backend/
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
CMD ["sh", "-c", "GHOSTGRID_DEMO_ORIGIN=http://127.0.0.1:${PORT:-8080} exec uvicorn backend.demo:app --host 0.0.0.0 --port ${PORT:-8080}"]

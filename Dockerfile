FROM mcr.microsoft.com/playwright/python:v1.64.1-noble
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
COPY requirements.txt ./
RUN python3 -m pip install --no-cache-dir -r requirements.txt
COPY app.py mcp_server.py server_entry.py ./
COPY radar ./radar
COPY scripts ./scripts
COPY frontend/dist ./frontend/dist
RUN useradd --uid 10001 --create-home radar && mkdir -p /app/data && chown -R radar:radar /app
USER radar
VOLUME ["/app/data"]
EXPOSE 8765
CMD ["python3", "/app/server_entry.py"]

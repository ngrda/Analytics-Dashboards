#!/usr/bin/env python3
"""
Servidor local para el dashboard de Novastyle.
Uso: python app.py
Luego abre http://localhost:8000/marketing_dashboard/index.html
(el navegador se abre solo)
"""
import http.server
import socketserver
import webbrowser
import os
import threading

PORT = 8000
HTML_FILE = "marketing_dashboard/index.html"

# Sirve desde la carpeta donde está este script, para que las rutas
# relativas (css/, js/, data/clean/*.csv) funcionen sin importar desde dónde
# se ejecute el comando.
os.chdir(os.path.dirname(os.path.abspath(__file__)))

class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        # Evita problemas de cache al recargar mientras desarrollas
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        super().end_headers()

def open_browser():
    webbrowser.open(f"http://localhost:{PORT}/{HTML_FILE}")

if __name__ == "__main__":
    with socketserver.TCPServer(("", PORT), Handler) as httpd:
        print(f"Sirviendo en http://localhost:{PORT}/{HTML_FILE}")
        print("Pulsa Ctrl+C para detener el servidor.")
        threading.Timer(0.6, open_browser).start()
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nServidor detenido.")

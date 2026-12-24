"""Gate in front of the router's websocket: only our own page gets through.

The remote-api plugin checks neither Origin nor a password, so any web page on this PC could drive robots.
Only the upgrade request is read; after that bytes are copied both ways, unparsed.
"""
import logging
import os
import socket
import threading
import time

log = logging.getLogger("zfleet.gate")
HEADER_MAX, HEADER_S, CHUNK, CONNECTIONS = 8192, 3.0, 65536, 64
FORBIDDEN = b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"


def _end(*sockets):
    for sock in sockets:
        try:
            sock.shutdown(socket.SHUT_RDWR)  # [cheesecake] wakes a blocked recv on Linux
        except OSError:
            pass
        sock.close()  # [cheesecake] and close() does on Windows


def _pipe(source, sink):
    try:
        while True:
            data = source.recv(CHUNK)
            if not data:
                break
            sink.sendall(data)  # [cheesecake] blocks while the sink is slow: one chunk held, back-pressure
    except OSError:
        pass
    _end(source, sink)


class Gate:
    def __init__(self, port, target, origins):
        self.target, self.origins = target, frozenset(origins)
        self._open, self._lock, self._closed, self._warned = set(), threading.Lock(), False, set()
        self._listener = socket.socket()
        if os.name != "nt":  # [cheesecake] restart through TIME_WAIT; on Windows the flag means "share the port"
            self._listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._listener.bind(("127.0.0.1", port))
        self._listener.listen(16)
        self.port = self._listener.getsockname()[1]
        self.hosts = ("127.0.0.1:%d" % self.port, "localhost:%d" % self.port)
        self._thread = threading.Thread(target=self._accept, name="zfleet-gate", daemon=True)
        self._thread.start()

    def _accept(self):
        while True:
            try:
                client, _ = self._listener.accept()
            except OSError:
                if self._closed:
                    return
                time.sleep(0.05)
                continue
            with self._lock:
                if self._closed or len(self._open) >= CONNECTIONS:
                    client.close()
                    continue
                self._open.add(client)
            threading.Thread(target=self._serve, args=(client,), name="zfleet-gate-client", daemon=True).start()

    @staticmethod
    def _request(client):
        data, deadline = b"", time.monotonic() + HEADER_S
        while b"\r\n\r\n" not in data:
            left = deadline - time.monotonic()  # [cheesecake] one deadline, so a trickle cannot extend it
            if left <= 0 or len(data) >= HEADER_MAX:
                return None
            client.settimeout(left)
            chunk = client.recv(HEADER_MAX - len(data))
            if not chunk:
                return None
            data += chunk
        return data

    def _allowed(self, request):
        lines = request.split(b"\r\n\r\n", 1)[0].decode("latin-1").split("\r\n")
        found = {"host": [], "origin": []}
        for line in lines[1:]:
            name, _, value = line.partition(":")
            if name.lower() in found:
                found[name.lower()].append(value.strip())
        ok = (lines[0].startswith("GET ") and len(found["host"]) == 1 and found["host"][0] in self.hosts
              and len(found["origin"]) == 1 and found["origin"][0] in self.origins)
        origin = ", ".join(found["origin"])[:100]
        if not ok and origin not in self._warned and len(self._warned) < 16:
            self._warned.add(origin)
            log.warning("refused a websocket from origin %r (a Vite UI needs --dev-origin)", origin)
        return ok

    def _serve(self, client):
        upstream = None
        try:
            request = self._request(client)
            if request is None:
                return
            if not self._allowed(request):
                client.sendall(FORBIDDEN)
                return
            upstream = socket.create_connection(self.target, timeout=3)
            with self._lock:
                if self._closed:
                    return
                self._open.add(upstream)
            for sock in (client, upstream):
                sock.settimeout(None)
                sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            upstream.sendall(request)
            back = threading.Thread(target=_pipe, args=(upstream, client), name="zfleet-gate-back", daemon=True)
            back.start()
            _pipe(client, upstream)
            back.join()
        except OSError:
            pass  # [cheesecake] router restarting or browser gone: the UI reconnects
        finally:
            with self._lock:
                self._open.difference_update((client, upstream))
            for sock in (client, upstream):
                if sock is not None:
                    sock.close()

    def close(self):
        with self._lock:
            self._closed, open_now = True, list(self._open)
        _end(self._listener, *open_now)
        self._thread.join(2)

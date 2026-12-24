import socket
import threading
import time

import pytest

from zfleet import gate as gate_module
from zfleet.gate import Gate

OURS = "http://127.0.0.1:8080"


class Upstream:
    def __init__(self):
        self.listener = socket.socket()
        self.listener.bind(("127.0.0.1", 0))
        self.listener.listen(8)
        self.address = self.listener.getsockname()
        self.connections = []
        threading.Thread(target=self._accept, daemon=True).start()

    def _accept(self):
        while True:
            try:
                self.connections.append(self.listener.accept()[0])
            except OSError:
                return

    def wait(self):
        deadline = time.monotonic() + 3
        while not self.connections and time.monotonic() < deadline:
            time.sleep(0.01)
        self.connections[0].settimeout(3)
        return self.connections[0]

    def close(self):
        for sock in [self.listener] + self.connections:
            sock.close()


@pytest.fixture
def pair():
    upstream = Upstream()
    gate = Gate(0, upstream.address, [OURS])
    yield gate, upstream
    gate.close()
    upstream.close()


def connect(gate, request):
    sock = socket.create_connection(("127.0.0.1", gate.port), 3)
    sock.settimeout(3)
    sock.sendall(request)
    return sock


def upgrade(gate, origin=OURS, host=None, method="GET", extra=""):
    lines = ["%s / HTTP/1.1" % method, "Host: %s" % (host or gate.hosts[0]), "Upgrade: websocket"]
    if origin is not None:
        lines.append("Origin: " + origin)
    return ("\r\n".join(lines) + "\r\n" + extra + "\r\n").encode()


def read(sock, size):
    data = b""
    while len(data) < size:
        chunk = sock.recv(size - len(data))
        if not chunk:
            break
        data += chunk
    return data


def closed(sock):
    try:
        return sock.recv(1) == b""
    except socket.timeout:
        return False
    except OSError:
        return True


@pytest.mark.parametrize("host", [0, 1])
def test_our_page_is_passed_through_byte_for_byte(pair, host):
    gate, upstream = pair
    request = upgrade(gate, host=gate.hosts[host])
    client = connect(gate, request + b"\x81early")
    server = upstream.wait()
    assert read(server, len(request) + 6) == request + b"\x81early"
    server.sendall(b"HTTP/1.1 101 Switching Protocols\r\n\r\n\x00\xff")
    assert read(client, 38).endswith(b"\r\n\r\n\x00\xff")
    client.sendall(b"frame")
    assert read(server, 5) == b"frame"
    server.close()
    assert closed(client), "router side closed but the browser side stayed open"
    second = connect(gate, upgrade(gate))
    deadline = time.monotonic() + 3
    while len(upstream.connections) < 2 and time.monotonic() < deadline:
        time.sleep(0.01)
    other = upstream.connections[1]
    other.settimeout(3)
    read(other, len(upgrade(gate)))
    second.close()
    assert closed(other), "browser side closed but the router side stayed open"


@pytest.mark.parametrize("change", [
    {"origin": "http://evil.example"}, {"origin": None}, {"origin": "null"}, {"origin": "https://127.0.0.1:8080"},
    {"origin": "http://127.0.0.1:8081"}, {"origin": "http://localhost:5173"}, {"host": "evil.example:80"},
    {"host": "127.0.0.1:1"}, {"method": "POST"}, {"extra": "Origin: http://evil.example\r\n"},
    {"extra": "host: evil.example\r\n"},
])
def test_anything_else_is_refused_and_never_reaches_the_router(pair, change):
    gate, upstream = pair
    client = connect(gate, upgrade(gate, **change))
    assert read(client, 12) == b"HTTP/1.1 403"
    assert not upstream.connections


def test_slow_or_oversized_requests_are_dropped(pair, monkeypatch):
    gate, upstream = pair
    oversized = upgrade(gate, extra="X: %s\r\n" % ("a" * gate_module.HEADER_MAX))  # [cheesecake] otherwise valid
    client = connect(gate, oversized)
    assert closed(client)
    monkeypatch.setattr(gate_module, "HEADER_S", 0.4)
    started = time.monotonic()
    client = connect(gate, b"GET / HTTP/1.1\r\n")

    def trickle():  # [cheesecake] never idle for HEADER_S: only a single deadline ends this
        try:
            while time.monotonic() - started < 2.5:
                time.sleep(0.1)
                client.sendall(b"X: 1\r\n")
        except OSError:
            pass
    threading.Thread(target=trickle, daemon=True).start()
    assert closed(client) and time.monotonic() - started < 1.5
    assert not upstream.connections


def test_a_slow_reader_holds_the_sender_back_instead_of_buffering(pair):
    gate, upstream = pair
    client = connect(gate, upgrade(gate))
    server = upstream.wait()
    read(server, len(upgrade(gate)))
    server.settimeout(0.5)
    block, sent = b"x" * 65536, 0
    with pytest.raises(socket.timeout):
        while sent < 256 * 1024 * 1024:
            server.sendall(block)
            sent += len(block)
    assert sent < 64 * 1024 * 1024, "the gate swallowed %d bytes nobody read" % sent
    assert read(client, sent) == b"x" * sent


def test_close_drops_live_connections_and_stops_listening(pair):
    gate, upstream = pair
    client = connect(gate, upgrade(gate))
    read(upstream.wait(), len(upgrade(gate)))
    gate.close()
    assert closed(client) and closed(upstream.connections[0])
    with pytest.raises(OSError):
        socket.create_connection(("127.0.0.1", gate.port), 0.3)

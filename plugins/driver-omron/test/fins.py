"""Independent check with the `fins` package (aphyt), a separate FINS client implementation.
usage: fins.py frames
       fins.py client udp|tcp PORT   -> talks to our simulator, prints JSON"""
import json, sys
from fins.udp import UDPFinsConnection
from fins.tcp import TCPFinsConnection
from fins.fins_common import FinsPLCMemoryAreas as A, FinsCommandCode as C

mode = sys.argv[1]
if mode == "frames":
    c = UDPFinsConnection()
    c.dest_net_add, c.dest_node_add, c.dest_unit_add = 0, 10, 0
    c.srce_net_add, c.srce_node_add, c.srce_unit_add = 0, 20, 0
    def frame(cmd, area, word, bit, n, data=b""):
        body = area + word.to_bytes(2, "big") + bit.to_bytes(1, "big") + n.to_bytes(2, "big") + data
        return c.fins_command_frame(cmd, body, service_id=b"\x07", gct=b"\x02").hex()
    areas = A()
    print(json.dumps([
        frame(C().MEMORY_AREA_READ, areas.DATA_MEMORY_WORD, 100, 0, 3),
        frame(C().MEMORY_AREA_READ, areas.CIO_WORD, 10, 0, 1),
        frame(C().MEMORY_AREA_READ, areas.EM1_WORD, 5, 0, 2),
        frame(C().MEMORY_AREA_WRITE, areas.DATA_MEMORY_WORD, 300, 0, 2, b"\x12\x34\xab\xcd"),
        frame(C().MEMORY_AREA_WRITE, areas.WORK_BIT, 5, 3, 1, b"\x01"),
    ]))
else:
    transport, port = sys.argv[2], int(sys.argv[3])
    if transport == "udp":
        c = UDPFinsConnection()
        c.dest_node_add, c.srce_node_add = 10, 20
        c.connect("127.0.0.1", port, 0)
    else:
        c = TCPFinsConnection()
        c.connect("127.0.0.1", port, 0)
    a = A()
    r = c.memory_area_read(a.DATA_MEMORY_WORD, (100).to_bytes(2, "big") + b"\x00", 3)
    res = {"read": r[14:].hex(), "end": r[12:14].hex()}
    w = c.memory_area_write(a.DATA_MEMORY_WORD, (400).to_bytes(2, "big") + b"\x00", b"\x00\x07\xff\xf8\x01\x2c", 3)
    res["wend"] = w[12:14].hex()
    res["read2"] = c.memory_area_read(a.DATA_MEMORY_WORD, (400).to_bytes(2, "big") + b"\x00", 3)[14:].hex()
    c.memory_area_write(a.WORK_BIT, (7).to_bytes(2, "big") + b"\x05", b"\x01", 1)
    res["bit"] = c.memory_area_read(a.WORK_WORD, (7).to_bytes(2, "big") + b"\x00", 1)[14:].hex()
    bad = c.memory_area_read(a.DATA_MEMORY_WORD, (40000).to_bytes(2, "big") + b"\x00", 1)
    res["bad"] = bad[12:14].hex()
    print(json.dumps(res))

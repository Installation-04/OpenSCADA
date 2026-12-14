"""Independent check with pymcprotocol (a separate MC protocol client implementation).
usage: pymc.py frames            -> prints the request frames pymcprotocol builds
       pymc.py client PORT [iqr] -> talks to our simulator, prints JSON results"""
import json, sys
import pymcprotocol

mode = sys.argv[1]
if mode == "frames":
    out = {}
    for plc in ("Q", "iQ-R"):
        c = pymcprotocol.Type3E(plctype=plc)
        sent = []
        c._send = lambda d, s=sent: s.append(d.hex())
        c._recv = lambda: (_ for _ in ()).throw(StopIteration())
        def grab(fn, *a):
            try: fn(*a)
            except BaseException: pass
        grab(c.batchread_wordunits, "D100", 3)
        grab(c.batchread_bitunits, "M10", 5)
        grab(c.batchread_wordunits, "W1A0", 2)
        grab(c.batchwrite_wordunits, "D300", [1, -1])
        grab(c.batchwrite_bitunits, "M20", [1, 0, 1])
        out[plc] = sent
    print(json.dumps(out))
else:
    port = int(sys.argv[2])
    c = pymcprotocol.Type3E(plctype="iQ-R" if len(sys.argv) > 3 else "Q")
    c.connect("127.0.0.1", port)
    res = {}
    res["words"] = c.batchread_wordunits("D100", 3)
    res["bits"] = c.batchread_bitunits("M10", 5)
    c.batchwrite_wordunits("D400", [7, -8, 300])
    c.batchwrite_bitunits("M30", [1, 0, 1, 1])
    res["words2"] = c.batchread_wordunits("D400", 3)
    res["bits2"] = c.batchread_bitunits("M30", 4)
    try:
        c.batchread_wordunits("D99999", 1)
        res["err"] = None
    except Exception as e:
        res["err"] = str(e)
    c.close()
    print(json.dumps(res))

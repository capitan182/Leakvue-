# Decode an Apple PacketLogger (.pklg) capture: ATT traffic (writes, notifications, discovery).
# Record: uint32 LE length (rest of record), uint32 LE seconds, uint32 LE microseconds, uint8 type, payload.
# Types: 0x00 HCI command, 0x01 HCI event, 0x02 ACL sent (phone -> device), 0x03 ACL received.
import sys, struct, datetime, collections

def records(path):
    data = open(path, 'rb').read()
    i = 0
    while i + 13 <= len(data):
        (n,) = struct.unpack_from('<I', data, i)
        if n < 9 or i + 4 + n > len(data):
            break
        sec, usec = struct.unpack_from('<II', data, i + 4)
        typ = data[i + 12]
        yield sec + usec / 1e6, typ, data[i + 13:i + 4 + n]
        i += 4 + n

ATT = {0x01: 'ERR', 0x02: 'MTU_REQ', 0x03: 'MTU_RSP', 0x04: 'FIND_INFO_REQ', 0x05: 'FIND_INFO_RSP', 0x06: 'FIND_BY_TYPE_REQ',
       0x07: 'FIND_BY_TYPE_RSP', 0x08: 'READ_BY_TYPE_REQ', 0x09: 'READ_BY_TYPE_RSP', 0x0a: 'READ_REQ', 0x0b: 'READ_RSP',
       0x10: 'READ_BY_GROUP_REQ', 0x11: 'READ_BY_GROUP_RSP', 0x12: 'WRITE_REQ', 0x13: 'WRITE_RSP', 0x52: 'WRITE_CMD',
       0x1b: 'NOTIFY', 0x1d: 'INDICATE', 0x1e: 'CONFIRM'}

def main(path, mode):
    reasm = {}
    t0 = None
    counts = collections.Counter()
    for t, typ, p in records(path):
        if t0 is None:
            t0 = t
        if typ == 0x01 and len(p) >= 2 and p[0] == 0x3e and len(p) > 3 and p[2] in (0x01, 0x0a):  # LE connection complete
            status = p[3]; handle = struct.unpack_from('<H', p, 4)[0]
            addr = ':'.join('%02x' % b for b in reversed(p[8:14]))
            print('%s CONNECT handle=0x%03x peer=%s status=%d' % (stamp(t), handle, addr, status))
        if typ == 0x01 and p and p[0] == 0x05:  # disconnection complete
            print('%s DISCONNECT handle=0x%03x reason=0x%02x' % (stamp(t), struct.unpack_from('<H', p, 3)[0], p[5]))
        if typ not in (0x02, 0x03) or len(p) < 4:
            continue
        hdr, ln = struct.unpack_from('<HH', p, 0)
        h = hdr & 0x0fff; pb = (hdr >> 12) & 3
        body = p[4:4 + ln]
        key = (h, typ)
        if pb in (0, 2):  # start of L2CAP frame
            if len(body) < 4:
                continue
            l2len, cid = struct.unpack_from('<HH', body, 0)
            reasm[key] = [l2len, cid, bytearray(body[4:])]
        elif pb == 1 and key in reasm:
            reasm[key][2] += body
        else:
            continue
        l2len, cid, buf = reasm[key]
        if len(buf) < l2len:
            continue
        del reasm[key]
        if cid != 4 or not buf:
            continue
        op = buf[0]
        name = ATT.get(op, 'op%02x' % op)
        d = 'phone->dev' if typ == 0x02 else 'dev->phone'
        counts[(h, name)] += 1
        if mode == 'all' or (mode == 'cmd' and op not in (0x1b,)) or (mode == 'notify' and op == 0x1b):
            att_h = struct.unpack_from('<H', buf, 1)[0] if len(buf) >= 3 else None
            val = bytes(buf[3:]) if op in (0x52, 0x12, 0x1b, 0x1d) else bytes(buf[1:])
            asc = ''.join(chr(b) if 32 <= b < 127 else '.' for b in val)
            print('%s +%7.3fs h=0x%03x %s %-17s %s%s |%s|' % (stamp(t), t - t0, h, d, name,
                  ('att=0x%04x ' % att_h) if op in (0x52, 0x12, 0x1b, 0x1d, 0x0a) else '', val.hex(' '), asc))
    print('--- counts (connection handle, ATT op):')
    for k, v in sorted(counts.items()):
        print('  conn 0x%03x %-18s %d' % (k[0], k[1], v))

def stamp(t):
    return datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime('%H:%M:%S.%f')[:-3]

if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else 'cmd')

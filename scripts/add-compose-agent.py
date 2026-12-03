#!/usr/bin/env python3
"""Register a scoped AI agent npub in the running sidecar container."""
import json
import os
import subprocess
import sys

BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
VALID_ROLES = ('agent:diagnose', 'agent:remediate', 'agent:configure')


def fail(message):
    raise RuntimeError(message)


def decode_npub(npub):
    if not npub or npub.lower() != npub or '1' not in npub:
        fail('NPUB must be a lowercase npub1... value.')
    separator = npub.rfind('1')
    if npub[:separator] != 'npub' or separator < 1:
        fail('NPUB must be an npub1... value.')
    try:
        data = [BECH32.index(char) for char in npub[separator + 1:]]
    except ValueError:
        fail('NPUB contains characters outside the Bech32 alphabet.')
    if len(data) < 7:
        fail('NPUB is too short to contain a key and checksum.')

    def polymod(values):
        generators = (0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3)
        checksum = 1
        for value in values:
            top = checksum >> 25
            checksum = ((checksum & 0x1ffffff) << 5) ^ value
            for index, generator in enumerate(generators):
                if (top >> index) & 1:
                    checksum ^= generator
        return checksum

    hrp = npub[:separator]
    expanded_hrp = [ord(char) >> 5 for char in hrp] + [0] + [ord(char) & 31 for char in hrp]
    if polymod(expanded_hrp + data) != 1:
        fail('NPUB has an invalid Bech32 checksum.')

    payload = data[:-6]
    output = bytearray()
    accumulator = bits = 0
    for value in payload:
        accumulator = (accumulator << 5) | value
        bits += 5
        while bits >= 8:
            bits -= 8
            output.append((accumulator >> bits) & 0xff)
    if bits >= 5 or ((accumulator << (8 - bits)) & 0xff):
        fail('NPUB contains invalid Bech32 padding.')
    if len(output) != 32:
        fail('NPUB must encode a 32-byte public key.')
    return output.hex()


def main():
    if os.geteuid() != 0:
        fail('run through make bundle-add-agent (which uses sudo) or as root')
    if len(sys.argv) not in (2, 3):
        fail('usage: make bundle-add-agent NPUB=npub1... [ROLE=agent:diagnose|agent:remediate|agent:configure]')

    npub = sys.argv[1].strip()
    role = sys.argv[2].strip() if len(sys.argv) == 3 else 'agent:diagnose'
    if role not in VALID_ROLES:
        fail(f'ROLE must be one of: {", ".join(VALID_ROLES)}')

    pubkey = decode_npub(npub)
    js = (
        "import { addAdmin, addLog, getConfig, setConfig } from './src/db.js';"
        "const [pubkey, role] = process.argv.slice(1);"
        "addAdmin(pubkey, 'active');"
        "const roles = { ...(getConfig('admin_roles') || {}), [pubkey]: role };"
        "setConfig('admin_roles', roles);"
        "addLog('info', 'Scoped AI agent key added from CLI', { pubkey, role });"
        "console.log(JSON.stringify({ pubkey, role }));"
    )
    result = subprocess.run(
        [
            'docker', 'compose', '-p', 'ncc-bundle', 'exec', '-T', 'sidecar',
            'node', '--input-type=module', '-e', js, pubkey, role,
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or '').strip()
        fail(f'failed to register agent in sidecar: {detail}')

    print(f'Registered {npub} ({pubkey}) with role {role}.')


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f'Agent provisioning failed: {error}', file=sys.stderr)
        sys.exit(1)

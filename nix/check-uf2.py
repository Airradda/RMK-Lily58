import struct
import sys
import tomllib
from pathlib import Path


BLOCK_SIZE = 512
HEADER = struct.Struct("<8I")
HEADER_MAGIC = (0x0A324655, 0x9E5D5157)
END_MAGIC = 0x0AB16F30
FAMILY_ID_PRESENT = 0x2000
NRF52840_FAMILY = 0xADA52840

APPLICATION_START = 0x1000
BOOTLOADER_START = 0xF4000


# The released IDs must survive clean builds. A new ID erases saved bonds.
STORAGE_IDS = {"rmk-lily58": 0x09C2A1E3, "rmk-lily58-rynk": 0x05E8C2D5}


def check_image(image, flash_limit, storage_id):
    if not image or len(image) % BLOCK_SIZE:
        raise ValueError("file must contain whole 512-byte UF2 blocks")

    block_count = len(image) // BLOCK_SIZE
    flash_end = APPLICATION_START
    payload = bytearray()
    for index in range(block_count):
        offset = index * BLOCK_SIZE
        magic1, magic2, flags, address, size, number, total, family = HEADER.unpack_from(image, offset)
        (end_magic,) = struct.unpack_from("<I", image, offset + BLOCK_SIZE - 4)
        if (magic1, magic2) != HEADER_MAGIC or end_magic != END_MAGIC:
            raise ValueError(f"block {index} has invalid UF2 magic")
        if flags != FAMILY_ID_PRESENT or family != NRF52840_FAMILY:
            raise ValueError(f"block {index} is not nRF52840 flash data")
        if number != index or total != block_count:
            raise ValueError(f"block {index} has invalid numbering")
        if not 0 < size <= BLOCK_SIZE - HEADER.size - 4 or size % 4 or address % 4:
            raise ValueError(f"block {index} has invalid payload size or alignment")
        if address < flash_end or address + size > flash_limit:
            raise ValueError(f"block {index} overlaps earlier data or writes outside application flash")
        if index == 0 and (address != APPLICATION_START or size < 8):
            raise ValueError("image is missing the application vector table")
        flash_end = address + size
        payload.extend(image[offset + HEADER.size : offset + HEADER.size + size])

    if struct.pack("<I", storage_id) not in payload:
        raise ValueError(f"missing RMK storage ID {storage_id:#010x}, check bond compatibility")
    (reset_vector,) = struct.unpack_from("<I", image, HEADER.size + 4)
    if reset_vector % 2 != 1 or not APPLICATION_START <= reset_vector < flash_end:
        raise ValueError("reset vector does not point to Thumb code in the application")
    return block_count


firmware_dir, config_path = map(Path, sys.argv[1:3])
storage_id = STORAGE_IDS[sys.argv[3]]
with config_path.open("rb") as config:
    flash_limit = min(tomllib.load(config)["storage"]["start_addr"], BOOTLOADER_START)

images = []
for name in ("lily58-left.uf2", "lily58-right.uf2"):
    try:
        image = (firmware_dir / name).read_bytes()
        blocks = check_image(image, flash_limit, storage_id)
    except (OSError, ValueError) as error:
        sys.exit(f"{name}: {error}")
    print(f"{name}: {blocks} valid nRF52840 blocks")
    images.append(image)

if images[0] == images[1]:
    sys.exit("left and right UF2 images are identical")

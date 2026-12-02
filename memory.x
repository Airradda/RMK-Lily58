MEMORY
{
  /* Start after the MBR and end before RMK storage at 0xA0000. */
  FLASH : ORIGIN = 0x00001000, LENGTH = 636K
  RAM   : ORIGIN = 0x20000008, LENGTH = 255K
}

# Caxenlo PRO ULTRA MAX — iOS ARM64 Native (.ipa)

4-Engine Native C++20 ARM64 NEON+DotProd bot for Cờ Tướng · Cờ Úp · Cờ Thế · Cờ Caro (`cotuong.zagoo.vn`):

1. **Cờ Tướng / Cờ Thế:** Official Pikafish (`ARM64 NEON+DotProd`, `-O3 -flto`, `master-net 50.3MB NNUE`, 6T Lazy SMP, Hash 512–1024 MB, True Ponder, ChessDB 3700+).
2. **Cờ Úp (Jieqi):** Maskfish Pro (`HNN + threat features`, 6T Lazy SMP) + 1-tap switch to AB-JChess (`NNUE`), with automatic endgame handoff to Pikafish 50.3MB when all hidden pieces are revealed.
3. **Cờ Caro (15×15):** Rapfi `250615` (`ARM64 NEON+DotProd`, full NNUE, 6T) + Vietnamese `CaroRules.ts` blocked-both-ends guard.

All 4 engines & NNUE networks are bundled offline inside `CaxenloPRO-ULTRA-MAX-unsigned.ipa` built automatically via GitHub Actions (`macos-15` Xcode ARM64).

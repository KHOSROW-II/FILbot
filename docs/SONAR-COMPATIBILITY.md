# Sonar compatibility (public upstream, Minecraft 1.20.4)

FILbot now has a narrowly scoped compatibility adapter for the public
[jonesdevelopment/Sonar](https://github.com/jonesdevelopment/sonar) verification
flow observed in its current `main` branch. It activates only after an absolute
player-position teleport in the public Sonar limbo range Y=3000–3499, which matches Sonar's public limbo gravity
challenge. It does not activate during ordinary world movement.

## Supported behavior

- It keeps Mineflayer's own physics responsible for the gravity/collision stage.
  It does not fabricate the falling trajectory.
- It prevents Mineflayer 4.39.0 from throwing on Sonar's intentionally invalid
  hotbar slot `-1`; valid slot changes still go through Mineflayer unchanged.
- It returns a main-hand arm-animation response to the public Sonar self-animation
  probe.
- For Minecraft 1.20.4 only, it handles the public boat and minecart stages with
  the packet shapes and ordering expected by the public `VehicleHandler`.
  The boat Y trajectory uses Sonar's public gravity constant and recurrence.
- After the complete public vehicle sequence, it recognizes the upstream success
  disconnect message and requests one reconnect. This corresponds to public
  Sonar's documented 1.20.4 flow, where successful verification disconnects the
  player and tells them to reconnect.

The default public Sonar configuration uses `minimum-packets: 2`. FILbot therefore
sends three input cycles. If the server's public Sonar configuration uses a
different value, set `FILBOT_SONAR_MIN_VEHICLE_PACKETS` to that exact integer
from 0 through 20.

## Deliberate limitations

- Map CAPTCHA is not solved or bypassed. When a map/map-data CAPTCHA packet is received, FILbot marks
  the session as requiring a human answer and does not claim successful
  verification.
- This implementation is based on public upstream source, not a private fork.
  Forks can change packet sequences, thresholds, or disconnect messages.
- The adapter is tested with a local protocol-event harness. It has not been
  verified against the user's private Sonar fork or a live server; a live test
  and the server's Sonar verbose/failure log are still needed to establish that
  the fork behaves like upstream.
- Only Minecraft 1.20.4 vehicle packets are actively handled. Other versions are
  detected but not simulated.

## Upstream source references

- [GravityHandler](https://github.com/jonesdevelopment/sonar/blob/main/common/src/main/java/xyz/jonesdev/sonar/common/verification/GravityHandler.java)
- [ProtocolHandler](https://github.com/jonesdevelopment/sonar/blob/main/common/src/main/java/xyz/jonesdev/sonar/common/verification/ProtocolHandler.java)
- [VehicleHandler](https://github.com/jonesdevelopment/sonar/blob/main/common/src/main/java/xyz/jonesdev/sonar/common/verification/VehicleHandler.java)
- [LoginHandler](https://github.com/jonesdevelopment/sonar/blob/main/common/src/main/java/xyz/jonesdev/sonar/common/verification/LoginHandler.java)
- [VerificationHandler](https://github.com/jonesdevelopment/sonar/blob/main/common/src/main/java/xyz/jonesdev/sonar/common/verification/VerificationHandler.java)

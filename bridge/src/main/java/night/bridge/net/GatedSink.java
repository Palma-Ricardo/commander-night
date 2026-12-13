package night.bridge.net;

import night.bridge.proto.ServerMsg;

/**
 * A sink that drops everything until opened. The scenario harness seats the
 * browser behind one while the bridge sets the board up, so the browser never
 * sees the scripted opening; the seat pump then opens it and replays the seat
 * from a keyframe (design §5.3). Opened once, on the pump thread.
 */
public final class GatedSink implements ClientSink {

    private final ClientSink delegate;
    private volatile boolean open;

    public GatedSink(ClientSink delegate) {
        this.delegate = delegate;
    }

    public void open() {
        open = true;
    }

    @Override
    public void send(ServerMsg msg) {
        if (open) {
            delegate.send(msg);
        }
    }
}

package net.ggff.hifly512.qingview;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LiveIslandPlugin.class);
        super.onCreate(savedInstanceState);
    }
}

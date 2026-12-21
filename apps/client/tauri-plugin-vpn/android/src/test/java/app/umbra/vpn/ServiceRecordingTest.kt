package app.umbra.vpn

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ServiceRecordingTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun onlyRecordsInsideOptInWindowEvenAfterProcessRestarts() {
        val file = folder.root.resolve("health")
        val journal = ServiceRecording(file)
        journal.record(1000, ServiceEvent.SERVICE_UP, 0)
        assertFalse(file.exists())
        journal.snapshot(2000)
        journal.record(1999, ServiceEvent.LINKS, 1)
        journal.record(2010, ServiceEvent.NATIVE_BACKUP, -1)
        val restored = ServiceRecording(file)
        restored.record(3000, ServiceEvent.RESTART, 0)
        restored.record(86402000, ServiceEvent.NATIVE_CHECK, 100)
        assertEquals("2000\n2010 NATIVE_BACKUP -1\n3000 RESTART 0\n", restored.snapshot(null))
        restored.snapshot(0)
        restored.record(3010, ServiceEvent.RESTARTED, 0)
        assertFalse(file.exists())
    }

    @Test fun boundsStorageAndToleratesAnUnavailableFile() {
        val file = folder.newFile()
        val journal = ServiceRecording(file)
        journal.snapshot(1000)
        file.appendText(" ".repeat(256 * 1024))
        journal.record(1001, ServiceEvent.SERVICE_UP, 0)
        assertTrue(journal.snapshot(null).endsWith("partial\n"))
        assertFalse(file.readText().contains("SERVICE_UP"))
        ServiceRecording(folder.root).record(1001, ServiceEvent.RESTART_FAILED, 0)
    }
}

#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <sys/types.h>
#include <unistd.h>
#include <signal.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include "freertos/event_groups.h"
#include "freertos/task.h"
#include "esp_system.h"
#include "esp_wifi.h"
#include <esp_http_server.h>

char *data = (char *) "1\n";

void socket_transmitter_sta_loop(bool (*is_wifi_connected)()) {
    int socket_fd = -1;
    while (1) {
        close(socket_fd);
        char *ip = (char *) "192.168.4.1";
        struct sockaddr_in caddr;
        caddr.sin_family = AF_INET;
        caddr.sin_port = htons(2223);
        while (!is_wifi_connected()) {
            // wait until connected to AP (poll every 100 ms: the old 1 s poll added up to 1 s to every outage)
            printf("wifi not connected. waiting...\n");
            vTaskDelay(100 / portTICK_PERIOD_MS);
        }
        printf("initial wifi connection established.\n");
        if (inet_aton(ip, &caddr.sin_addr) == 0) {
            printf("ERROR: inet_aton\n");
            continue;
        }

        socket_fd = socket(PF_INET, SOCK_DGRAM, 0);
        if (socket_fd == -1) {
            printf("ERROR: Socket creation error [%s]\n", strerror(errno));
            continue;
        }
        if (connect(socket_fd, (const struct sockaddr *) &caddr, sizeof(struct sockaddr)) == -1) {
            printf("ERROR: socket connection error [%s]\n", strerror(errno));
            continue;
        }

        printf("sending frames.\n");
#if defined CONFIG_PACKET_RATE && (CONFIG_PACKET_RATE > 0)
        const TickType_t period = pdMS_TO_TICKS(1000 / CONFIG_PACKET_RATE);  // 20 ticks = 50.00 Hz at CONFIG_FREERTOS_HZ=1000
#else
        const TickType_t period = pdMS_TO_TICKS(10);
#endif
        // Fixed TX grid. The old loop subtracted a lag in *seconds* from a period in *ms*
        // (floor(20 - 0.02) = 19 ticks + sendto time), giving a 19/20-tick mix (measured 19.97 ms).
        TickType_t last_wake = xTaskGetTickCount();
        while (1) {
            if (!is_wifi_connected()) {
                printf("ERROR: wifi is not connected\n");
                break;
            }
            // 'data', not '&data' (the old call sent 2 bytes of the pointer value); a failed send just skips this slot.
            sendto(socket_fd, data, strlen(data), 0, (const struct sockaddr *) &caddr, sizeof(caddr));
            TickType_t now = xTaskGetTickCount();
            if (now - last_wake > period) last_wake = now;  // fell behind (long block): resync instead of a catch-up burst
            vTaskDelayUntil(&last_wake, period);
        }
    }
}

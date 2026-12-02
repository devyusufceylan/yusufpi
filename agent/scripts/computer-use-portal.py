#!/usr/bin/env python3
"""Request one non-interactive screenshot through the desktop portal."""

import sys
import uuid

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib


def screenshot():
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    service = 'org.freedesktop.portal.Desktop'
    token = 'screenshot_' + uuid.uuid4().hex
    sender = bus.get_unique_name()[1:].replace('.', '_')
    request = f'/org/freedesktop/portal/desktop/request/{sender}/{token}'
    loop = GLib.MainLoop()
    reply = []

    def response(_bus, _sender, _path, _interface, _signal, value):
        reply.append(value.unpack())
        loop.quit()

    subscription = bus.signal_subscribe(service, 'org.freedesktop.portal.Request',
                                        'Response', request, None, Gio.DBusSignalFlags.NONE, response)
    timeout = None
    try:
        options = {'handle_token': GLib.Variant('s', token), 'interactive': GLib.Variant('b', False)}
        result = bus.call_sync(service, '/org/freedesktop/portal/desktop',
                               'org.freedesktop.portal.Screenshot', 'Screenshot',
                               GLib.Variant('(sa{sv})', ('', options)), GLib.VariantType.new('(o)'),
                               Gio.DBusCallFlags.NONE, 5000, None)
        if result.unpack()[0] != request:
            raise RuntimeError('The desktop portal did not honor the screenshot request handle.')
        timeout = GLib.timeout_source_new(5000)
        timeout.set_callback(lambda *_: (loop.quit(), False)[1])
        timeout.attach(loop.get_context())
        loop.run()
        if not reply:
            bus.call_sync(service, request, 'org.freedesktop.portal.Request', 'Close', None, None,
                          Gio.DBusCallFlags.NONE, 2000, None)
            raise RuntimeError('The desktop may be asking for screenshot permission; approve it, then retry.')
        code, values = reply[0]
        if code or not values.get('uri'):
            raise RuntimeError('The desktop did not grant the screenshot. Allow screenshots in the desktop permission dialog or settings, then retry.')
        file = Gio.File.new_for_uri(values['uri'])
        local_path = file.get_path() if file.is_native() else None
        if not local_path:
            raise RuntimeError('The screenshot portal did not return a local image.')
        print(local_path)
    finally:
        if timeout:
            timeout.destroy()
        bus.signal_unsubscribe(subscription)


if __name__ == '__main__':
    try:
        screenshot()
    except (GLib.Error, RuntimeError) as error:
        sys.exit(str(error))

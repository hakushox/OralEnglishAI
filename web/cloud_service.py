"""云端客户端来源。将来可注入由统一服务签发的短期客户端，网页不能指定服务器地址。"""
from web import credentials


class CloudSession:
    """同一次操作中按需读取各平台一次，授权失败后停止访问系统凭据。"""

    def __init__(self, resolve=None):
        self.resolve = resolve or credentials.providers
        self.loaded = {}
        self.revisions = {}
        self.denied = False

    def groups(self, target=''):
        if self.denied:
            return
        name = target.split('/')[0]
        names = (name,) if name else credentials.NAMES
        for key in names:
            version = credentials.revision(key)
            if self.revisions.get(key) != version:
                self.loaded.pop(key, None)
                self.revisions[key] = version
            if key not in self.loaded:
                providers, states = self.resolve(only=key)
                if states.get(key) == 'locked':
                    self.denied = True
                    self.loaded.clear()
                    return
                self.loaded[key] = providers
            # 自动模式下先用已配置的首个平台，其他平台只在调用失败后读取。
            if self.loaded[key]:
                yield self.loaded[key]
        return
